import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';

test('original -> vocal arrangement -> editable score -> MIDI export', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDemoWorkspace(page);
  await expect(page.getByRole('heading', { name: 'Blue Hour', exact: true })).toBeVisible();
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  const originalNotes = await page.getByTestId('score-note').count();
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  await page.getByRole('button', { name: '生成阿卡贝拉谱', exact: true }).click();
  await expect(page.getByRole('tab', { name: /阿卡贝拉/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '重新编配', exact: true })).toBeVisible();
  await expect(page.locator('.arrangement-version-heading')).toContainText('当前编配');
  // Click painted notation, not the potentially empty center of an SVG group.
  await page.getByTestId('score-note').first().locator('path').first().click();
  const originalPitch = await page.locator('.selected-pitch h3').textContent();
  await page.getByRole('button', { name: '显示编辑面板', exact: true }).click();
  await page.getByRole('button', { name: '升高半音', exact: true }).click();
  await expect(page.locator('.selected-pitch h3')).not.toHaveText(originalPitch!);
  await page.getByLabel('音符歌词', { exact: true }).fill('doo');
  await page.getByLabel('音符歌词', { exact: true }).press('Enter');
  await expect(page.getByLabel('音符歌词', { exact: true })).toHaveValue('doo');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.getByRole('tab', { name: '原曲总谱', exact: true }).click();
  await expect(page.getByRole('tab', { name: '原曲总谱', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('score-note')).toHaveCount(originalNotes);
  await page.getByRole('tab', { name: /阿卡贝拉/ }).click();
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('button', { name: '更多格式', exact: true }).click();
  await page.getByRole('radio', { name: 'MIDI', exact: true }).check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出文件', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.mid$/);
  expect(errors).toEqual([]);
});

test('practice WAV exports the selected part independently of the playback mix', async ({ page }) => {
  const score = createBlankProject();
  score.title = '练习音频测试';
  score.measures = 1;
  const note = { id: 'piano-note', midi: 60, start: 2, duration: 1, velocity: .8 };
  score.parts[0].solo = true;
  score.parts[0].notes = [note];
  score.parts.push({
    ...score.parts[0],
    id: 'flute',
    name: '长笛练习声部',
    shortName: 'Flute',
    instrument: 'flute',
    program: 73,
    solo: false,
    muted: true,
    notes: [{ ...note, id: 'flute-note', midi: 72, start: 0 }],
  });
  await page.addInitScript((source) => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
  }, score);
  await page.goto('/');
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await page.getByRole('combobox', { name: '谱面声部', exact: true }).click();
  await page.getByRole('option', { name: /长笛练习声部/ }).click();
  await page.getByRole('button', { name: '导出', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: '导出', exact: true });
  const wav = dialog.getByRole('radio', { name: '练习音频 WAV', exact: true });
  await wav.check();
  await expect(wav).toBeChecked();
  const scope = dialog.getByLabel('导出声部');
  await expect(scope).toHaveValue('flute');
  await scope.selectOption({ label: '完整总谱 · 2 个声部' });
  await expect(scope).toHaveValue('');
  await scope.selectOption('flute');
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出文件', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('练习音频测试-Flute-rehearsal.wav');
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.subarray(8, 12).toString()).toBe('WAVE');
  const bytesPerSecond = bytes.readUInt32LE(28);
  const samples = bytes.subarray(44);
  // The muted flute plays before one second. The soloed piano enters after it.
  expect(samples.subarray(0, bytesPerSecond).some((byte) => byte !== 0)).toBe(true);
  expect(samples.subarray(bytesPerSecond).every((byte) => byte === 0)).toBe(true);
  expect((await exportedProject(page)).parts).toEqual(score.parts);
});

test('mobile app fits viewport with independent score scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemoWorkspace(page);
  await expect(page.getByRole('button', { name: '显示声部面板', exact: true })).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    page: document.documentElement.scrollWidth,
    score: document.querySelector('.score-scroll')!.scrollWidth,
  }));
  expect(dimensions.page).toBe(dimensions.viewport);
  expect(dimensions.score).toBeGreaterThan(dimensions.viewport);
  await page.getByRole('button', { name: '显示声部面板', exact: true }).click();
  await expect(page.getByRole('button', { name: '工程库', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导入乐谱或音频', exact: true })).toHaveCount(1);
});

test('real audio transport checks in an isolated original fixture', async ({ page }) => {
  await page.goto('/tests/browser-audio.html');
  await page.getByRole('button', { name: 'Run browser audio checks', exact: true }).click();
  await expect(page.locator('#status')).toContainText('PASS 16/16', { timeout: 30000 });
  const results = JSON.parse(await page.locator('#results').innerText()) as Array<{ pass: boolean }>;
  expect(results.every((result) => result.pass)).toBe(true);
});

test('rehearsal scope and quick loops do not change score content', async ({ page }) => {
  await openDemoWorkspace(page);
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  const before = await exportedProject(page);
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await page.getByRole('button', { name: '练习 长笛 · 主旋律', exact: true }).click();
  await page.getByRole('button', { name: '循环第 5 至 8 小节', exact: true }).click();
  await page.getByRole('button', { name: /^播放设置/ }).click();
  await expect(page.getByLabel('循环开始小节', { exact: true })).toHaveValue('5');
  await expect(page.getByLabel('循环结束小节', { exact: true })).toHaveValue('8');
  await expect(page.getByRole('button', { name: '小节循环', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: '音符输入', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '关闭播放设置', exact: true }).click();
  await page.getByTestId('score-note').first().locator('path').first().click();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Delete');
  const after = await exportedProject(page);
  expect(after.parts).toEqual(before.parts);
  expect(after.chords).toEqual(before.chords);
  await page.getByRole('button', { name: '返回编辑', exact: true }).click();
  await expect(page.getByRole('button', { name: '音符输入', exact: true })).toBeVisible();
});

test('phone rehearsal fits its part and editing keeps both the note wheel and properties accessible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await page.getByRole('button', { name: '显示声部面板', exact: true }).click();
  await page.getByRole('button', { name: '练习 长笛 · 主旋律', exact: true }).click();
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  const bounds = await page.evaluate(() => {
    const score = document.querySelector('.score-scroll')!;
    return {
      viewport: innerWidth,
      page: document.documentElement.scrollWidth,
      score: score.scrollWidth,
      width: score.clientWidth,
    };
  });
  expect(bounds.page).toBe(bounds.viewport);
  expect(bounds.score).toBeLessThanOrEqual(bounds.width + 1);
  await page.getByRole('button', { name: '返回编辑', exact: true }).click();
  const note = page.getByTestId('score-note').first().locator('path').first();
  const wheel = page.getByRole('group', { name: '音符快捷轮盘', exact: true });
  const lyrics = page.getByLabel('音符歌词', { exact: true });
  await note.click();
  await expect(wheel).toBeVisible();
  await expect(lyrics).toBeHidden();

  await page.getByRole('button', { name: '显示编辑面板', exact: true }).click();
  await expect(wheel).toBeHidden();
  await expect(page.locator('.selected-pitch h3')).toHaveText('A4');
  await expect(lyrics).toBeVisible();
  await lyrics.fill('la');
  await lyrics.press('Enter');
  await expect(lyrics).toHaveValue('la');

  await page.getByRole('button', { name: '关闭编辑面板', exact: true }).click();
  await note.click();
  await expect(wheel).toBeVisible();
});

test('clicking Pause after editing a loop field commits the range without restarting playback', async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await page.getByRole('button', { name: '循环第 5 至 8 小节', exact: true }).click();
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: /^播放设置/ }).click();
  await page.getByLabel('循环开始小节', { exact: true }).fill('6');
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(page.getByLabel('循环开始小节', { exact: true })).toHaveValue('6');
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await expect(page.locator('.meter-bars .lit')).toHaveCount(0);
});

test('playback settings disclose controls and retain active state after Escape', async ({ page }) => {
  await openDemoWorkspace(page);
  const trigger = page.getByRole('button', { name: /^播放设置/ });
  const loop = page.getByRole('button', { name: '小节循环', exact: true });
  await expect(loop).not.toBeVisible();
  await trigger.press('Space');
  await expect(loop).toBeVisible();
  await loop.click();
  await page.getByRole('button', { name: '节拍器', exact: true }).click();
  await page.getByRole('switch', { name: '预备拍', exact: true }).click();
  await page.getByLabel('循环结束小节', { exact: true }).fill('8');
  await page.getByLabel('循环结束小节', { exact: true }).press('Tab');
  await page.keyboard.press('Escape');
  await expect(loop).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAccessibleName('播放设置，循环第 1 至 8 小节，节拍器已开，预备拍已开');
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await trigger.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('循环结束小节', { exact: true })).toHaveValue('8');
  await page.getByRole('heading', { name: 'Blue Hour', exact: true }).click();
  await expect(loop).not.toBeVisible();
});

test('switching a mobile rehearsal part keeps the current measure in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await page.getByRole('spinbutton', { name: '跳转小节', exact: true }).fill('6');
  await page.getByRole('spinbutton', { name: '跳转小节', exact: true }).press('Enter');
  await page.getByRole('button', { name: '显示声部面板', exact: true }).click();
  await page.getByRole('button', { name: '练习 长笛 · 主旋律', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const area = document.querySelector('.score-scroll')!.getBoundingClientRect();
    const line = [...document.querySelectorAll('.notation svg')].find((node) => node.getAttribute('aria-label')?.includes('第 5 小节起'));
    const box = line?.getBoundingClientRect();
    return Boolean(box && box.top < area.bottom && box.bottom > area.top);
  })).toBe(true);
});
