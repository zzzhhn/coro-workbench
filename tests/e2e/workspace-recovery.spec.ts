import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { encodeLocalState } from '../../src/lib/localCodec';

const key = 'coro.session.v1';
const source = { ...createBlankProject(), title: '原有本机工程' };
const supported = { source, active: 'source', savedAt: source.updatedAt };

async function seedCache(page: Page, raw: string) {
  // Avoid mounting the workbench before seeding, including its pagehide writer.
  await page.goto('/tests/browser-engraving.html');
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw });
  await page.goto('/');
}

test('a first visit opens the import entry and cancelling leaves the workspace empty', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const entry = page.getByRole('button', { name: '导入乐谱或音频', exact: true });
  const dialog = page.getByRole('dialog', { name: '导入音频或乐谱' });
  await expect(entry).toBeVisible();
  await expect(page.getByRole('button', { name: '打开示例', exact: true })).toBeVisible();
  await page.keyboard.press('Meta+o');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  await page.clock.runFor(750);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBeNull();
  await page.reload();
  await expect(entry).toBeVisible();
});

test('the first imported score becomes the saved workspace', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '导入乐谱或音频', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导入音频或乐谱' });
  await dialog.getByLabel('选择音乐文件').setInputFiles('tests/fixtures/omr-review/twinkle/source.musicxml');
  await dialog.getByRole('button', { name: '导入乐谱', exact: true }).click();
  const heading = page.getByRole('heading', { name: /Twinkle, Twinkle/, level: 1 });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
});

test('an unfinished recognition can be resumed from the empty entry', async ({ page }) => {
  const id = 'a'.repeat(32);
  await page.route(`**/api/omr/jobs/${id}`, (route) => route.fulfill({ json: {
    id, status: 'running', progress: 30, stage: 'transcribing', message: '正在识别测试乐谱',
  } }));
  await page.goto('/tests/browser-engraving.html');
  await page.evaluate(({ pendingKey, pending }) => localStorage.setItem(pendingKey, pending), {
    pendingKey: 'coro.pending-analysis.v1',
    pending: `omr:${id}`,
  });
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: '导入音频或乐谱' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  const resume = page.getByRole('button', { name: '查看导入进度', exact: true });
  await expect(resume).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBeNull();
  await resume.click();
  await expect(dialog).toBeVisible();
});

test('an unreadable saved document remains untouched until it can be read again', async ({ page }) => {
  const raw = encodeLocalState({
    ...supported,
    active: 'arrangement',
    arrangement: { ...source, id: 'future-arrangement', version: 999 },
  });
  await page.clock.install();
  await seedCache(page, raw);
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();
  await expect(page.getByTestId('score')).toHaveCount(0);
  await page.clock.runFor(750);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(raw);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载原始缓存' }).click();
  expect(await readFile((await (await download).path())!, 'utf8')).toBe(raw);
  await page.getByRole('button', { name: '重新读取缓存' }).click();
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();

  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw: encodeLocalState(supported) });
  await page.getByRole('button', { name: '重新读取缓存' }).click();
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
});

test('opening a blank score backs up the entire damaged cache first', async ({ page }) => {
  const raw = 'coro-z1:4096:@@truncated';
  await seedCache(page, raw);
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '备份缓存并新建空白乐谱' }).click();
  expect(await readFile((await (await download).path())!, 'utf8')).toBe(raw);
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
  await expect(page.getByTestId('score-note')).toHaveCount(0);

  const records = await page.evaluate(async () => {
    const { databaseRequest } = await import('/src/lib/projectDatabase.ts');
    return await databaseRequest('meta', 'readonly', (store) => store.getAll());
  });
  expect(records).toContainEqual(expect.objectContaining({ raw }));
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).not.toBe(raw);
  await page.reload();
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
});

test('supported scores retain extra workspace fields through autosave and reopening from the library', async ({ page }) => {
  const future = { futureWorkspaceMetadata: { labels: ['保留原值'], selected: null } };
  const original = encodeLocalState({ ...supported, ...future });
  await seedCache(page, original);
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
  const readCurrent = () => page.evaluate(async () => {
    const { readWorkspace } = await import('/src/lib/storage.ts');
    return readWorkspace();
  });

  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), key)).not.toBe(original);
  expect(await readCurrent()).toMatchObject(future);
  await page.getByRole('button', { name: '显示声部面板', exact: true }).click();
  await page.getByRole('button', { name: '新建空白乐谱' }).click();
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
  await expect.poll(async () => (await readCurrent())?.source.title).toBe('未命名乐谱');
  expect(await readCurrent()).not.toHaveProperty('futureWorkspaceMetadata');

  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('dialog', { name: '工程库' }).getByRole('button', { name: /^原有本机工程/ }).click();
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
  await expect.poll(readCurrent).toMatchObject(future);
});
