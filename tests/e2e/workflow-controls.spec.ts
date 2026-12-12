import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject } from './workspace-helpers';

async function openScore(page: Page) {
  const source = createBlankProject();
  source.parts = ['one', 'two'].map((id, index) => ({ ...source.parts[0], id, name: `声部 ${index+1}`, shortName: `P${index+1}`,
    notes: Array.from({ length: 16 }, (_, n) => ({ id: `${id}-${n}`, midi: 60+n%8, start: n*2,
      duration: 1, confidence: index ? .4 : .95, velocity: .8 })) }));
  await page.addInitScript(source => localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt })), source);
  await page.goto('/');
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  return source;
}

async function selectFirstBar(page: Page) {
  const heads = page.locator('[data-part-id="one"] path.abcjs-notehead');
  await heads.first().click(); await heads.nth(1).click({ modifiers: ['Shift'] });
  const bar = page.getByRole('status', { name: '已选范围' });
  await expect(bar).toContainText('2 个音符');
  return bar;
}

test('workflow controls: keyboard review locates the right staff and preserves the queue cursor', async ({ page }) => {
  await openScore(page);
  await page.getByRole('button', { name: '显示编辑面板' }).click();
  const check = page.getByRole('tab', { name: /^校对/ });
  await check.click();
  const list = page.getByRole('listbox', { name: '待校对位置' });
  await list.focus(); await list.press('End');
  await expect(page.locator('.selected-note')).toHaveCount(0);
  await expect(list.getByRole('option').last()).toHaveAttribute('aria-selected', 'true');
  const scroll = await list.evaluate(el => el.scrollTop); expect(scroll).toBeGreaterThan(0);
  await list.press('Enter'); await expect(check).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.queue-detail')).toContainText('声部 2 · 第 8 小节，第 3 拍');
  await expect(page.locator('.selected-note[data-part-id="two"]').first()).toBeAttached();
  await page.getByRole('button', { name: '回到队列' }).click();
  await expect(list).toBeFocused(); expect(await list.evaluate(el => el.scrollTop)).toBe(scroll);
  await list.press('ArrowUp'); await list.press('Enter');
  await page.getByRole('button', { name: '编辑音符' }).click();
  await expect(page.getByLabel('音符时值')).toBeFocused();
  await expect(page.getByLabel('音符起拍')).toHaveValue('28');
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
});

test('workflow controls: the inspector pages through the same bar and note issues as Next', async ({ page }) => {
  const source = createBlankProject();
  source.measures = 40;
  source.chords = Array.from({ length: 32 }, (_, i) => ({ start: i * 4, symbol: 'B66', duration: 4, pitches: [59, 63, 66] }));
  source.parts[0].notes = [{ id: 'late', midi: 64, start: 132, duration: 1, velocity: .8, confidence: .4 }];
  await page.addInitScript(source => localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt })), source);
  await page.goto('/');
  await page.getByRole('button', { name: '显示编辑面板' }).click();
  const check = page.getByRole('tab', { name: /^校对/ });
  await check.click();
  const list = page.getByRole('listbox', { name: '待校对位置' });
  await expect(list.getByRole('option')).toHaveCount(30);
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(list.getByRole('option')).toHaveCount(3);
  await list.press('Enter');
  await expect(page.locator('.queue-detail')).toContainText('第 31 小节');
  await expect(page.locator('.queue-detail button')).toHaveCount(1);
  const next = page.getByRole('button', { name: '下一处待校对' });
  await expect(next).toContainText('31/33');
  await next.click();
  await expect(next).toContainText('32/33');
  await page.getByRole('button', { name: '显示编辑面板' }).click();
  await expect(list.getByRole('option', { selected: true })).toContainText('第 32 小节');
  await list.press('ArrowDown'); await list.press('Enter');
  await expect(page.locator('.queue-detail')).toContainText('第 34 小节');
  await expect(page.getByRole('button', { name: '试听音高' })).toBeEnabled();
});

test('workflow controls: audition plays the draft semitone only on demand, commits only on apply', async ({ page }) => {
  await page.addInitScript(() => {
    const tones: number[] = []; Object.assign(window, { testTones: tones });
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function(at?: number) { tones.push(this.frequency.value); start.call(this, at); };
  });
  await openScore(page);
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  await page.getByLabel('合唱编制').selectOption('solo-satb');
  await page.locator('summary').filter({ hasText: '编配设置' }).click();
  await page.getByText('歌手音域', { exact: true }).click();
  await page.getByRole('checkbox', { name: '女高', exact: true }).check();
  const high = page.getByLabel('女高最高音', { exact: true });
  const tryButton = page.getByRole('button', { name: '试唱女高最高音' });
  await expect(high).toHaveValue('77'); await tryButton.click();
  const wheel = page.getByRole('listbox', { name: '女高最高音候选' });
  await expect(wheel).toBeFocused(); await wheel.press('ArrowDown'); await wheel.press('ArrowDown');
  const tones = () => page.evaluate(() => (window as Window & { testTones: number[] }).testTones);
  await expect(high).toHaveValue('77'); expect(await tones()).toEqual([]);
  await page.getByRole('button', { name: '听参考音' }).click();
  await expect.poll(async () => (await tones()).length).toBe(1);
  expect((await tones())[0]).toBeCloseTo(440 * 2**(10/12), 2);
  await wheel.press('Escape'); await expect(tryButton).toBeFocused(); await expect(high).toHaveValue('77');
  await tryButton.click(); await wheel.press('ArrowDown'); await wheel.press('ArrowDown');
  await page.getByRole('button', { name: '采用 G5' }).click(); await expect(high).toHaveValue('79');
  await high.selectOption('78'); await expect(high).toHaveValue('78');
});

test('workflow controls: reading or closing a receipt never clears the clipboard', async ({ page }) => {
  await openScore(page); const bar = await selectFirstBar(page);
  await bar.getByRole('button', { name: /复制/ }).click();
  const toast = page.locator('.toast[role=status]');
  await toast.locator('[tabindex]').focus(); await page.waitForTimeout(3950);
  await expect(toast).toContainText('已复制'); await page.keyboard.press('Escape'); await expect(toast).toHaveCount(0);
  await expect(bar.getByRole('button', { name: /覆盖粘贴/ })).toBeEnabled();
  await bar.getByRole('button', { name: /复制/ }).click(); await expect(toast).toBeVisible();
  const bounds = (await toast.locator('.swipe-toast__title').boundingBox())!;
  const x = bounds.x+15, y = bounds.y+bounds.height/2;
  await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x,y+75,{ steps: 8 }); await page.mouse.up();
  await expect(toast).toHaveCount(0); await expect(bar).toContainText('2 个音符');
});

test('workflow controls: phone range audition stays above the sticky generation buttons', async ({ page }) => {
  await page.setViewportSize({ width:390, height:844 });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await openScore(page);
  await page.getByRole('button', { name:'生成阿卡贝拉', exact:true }).click();
  await page.getByLabel('合唱编制').selectOption('solo-satb');
  await page.locator('summary').filter({ hasText:'编配设置' }).click();
  await page.getByText('歌手音域', { exact:true }).click();
  await page.getByRole('checkbox', { name:'女高', exact:true }).check();
  await page.getByRole('button', { name:'试唱女高最高音' }).click();
  const group = page.getByRole('group', { name:'女高音域试唱' });
  await expect(group.getByRole('listbox')).toBeFocused();
  const bounds = (await group.boundingBox())!, actions = (await page.locator('.arrange-actions').boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x+bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y+bounds.height).toBeLessThanOrEqual(actions.y);
});

test('workflow controls: contextual clear undo expires but never consumes newer or unrelated edits', async ({ page }) => {
  const before = await openScore(page); const bar = await selectFirstBar(page);
  const clear = bar.getByRole('button', { name:'清空', exact:true });
  const restore = bar.getByRole('button', { name:'撤销清空', exact:true });
  await clear.click(); await expect(bar).toContainText('0 个音符');
  await restore.click(); await expect(bar).toContainText('2 个音符');
  expect((await exportedProject(page)).parts).toEqual(before.parts);
  await clear.click(); await page.mouse.move(0,0);
  await expect(restore).toHaveCount(0, { timeout: 8000 });
  const cleared = await exportedProject(page);
  expect(cleared.parts[1]).toEqual(before.parts[1]); expect(cleared.measures).toBe(before.measures);
  await page.keyboard.press('Control+z'); await expect(bar).toContainText('2 个音符');
  await clear.click(); const tempo = page.getByRole('spinbutton', { name: '播放速度 BPM' });
  await tempo.fill('90'); await tempo.press('Enter'); await expect(restore).toHaveCount(0);
  const undo = page.getByRole('button', { name:'撤销', exact:true }); await undo.click();
  await expect(tempo).toHaveValue('100'); await expect(bar).toContainText('0 个音符');
  await undo.click(); await expect(bar).toContainText('2 个音符');
});

test('workflow progress: PDF completion is separate from opening; retry uses the same result and tempo', async ({ page }) => {
  const id = 'b'.repeat(32);
  const musicxml = await readFile('tests/fixtures/omr-review/twinkle/source.musicxml', 'utf8');
  const queued = { id, status: 'queued', progress: 0, stage: 'queued', message: '' };
  let stage = 0, submitted = 0, polled = 0;
  await page.route('**/api/health', r => r.fulfill({ json: { status: 'ok', engines: { omr: { ready: true, engines: { homr: { ready: true } } } } } }));
  await page.route('**/api/omr', r => { submitted++; return r.fulfill({json: queued}); });
  await page.route(`**/api/omr/jobs/${id}`, r => {
    polled++; return r.fulfill({json: !stage ? queued : stage === 1 ? { ...queued, status: 'running', stage: 'recognizing', progress: 37 } : {
      ...queued, status: 'complete', stage: 'complete', progress: 100, musicxml, source: { filename: '状态测试.pdf', engine: 'homr' } } });
  });
  await page.goto('/tests/browser-storage.html');
  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('button', { name: '导入音乐', exact: true }).click();
  await page.getByLabel('选择音乐文件').setInputFiles({ name:'test.pdf', mimeType:'application/pdf', buffer:Buffer.from('%PDF-test') });
  await page.getByRole('button', { name: '识别并生成乐谱' }).click();
  const states = page.getByRole('status', { name: '导入状态' });
  const rows = states.locator('.job-state-line');
  await expect(rows.first()).toHaveAttribute('data-state','pending'); await expect(states).not.toContainText('%');
  stage = 1; await expect(rows.first()).toContainText('37%'); await expect(rows.last()).toHaveAttribute('data-state','pending');
  stage = 2; await expect(rows.first()).toHaveAttribute('data-state','done'); await expect(rows.last()).toContainText('等待确认速度');
  await page.getByRole('region', { name:'确认速度' }).getByRole('spinbutton').fill('68');
  await page.getByRole('button', { name:'打开识别结果' }).click();
  await expect(rows.last()).toHaveAttribute('data-state','failed'); await expect(rows.first()).toHaveAttribute('data-state','done');
  const requests = polled;
  await page.locator('#allow-archive').evaluate((button: HTMLButtonElement) => button.click());
  await page.getByRole('button', { name:'重试打开' }).click();
  await expect(page.getByRole('heading', { name:'状态测试', exact:true, level:1 })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name:'播放速度 BPM' })).toHaveValue('68');
  expect({submitted, polled}).toEqual({submitted:1, polled:requests});
});

test('range preview works without custom settings and the modal menu owns Escape', async ({ page }) => {
  await openScore(page);
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const preset = dialog.getByRole('combobox', { name: '合唱编制' });
  await preset.click();
  const menu = dialog.getByRole('listbox', { name: '合唱编制' });
  await expect(menu).toBeVisible();
  await preset.press('End');
  await preset.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(preset).toBeFocused();
  await preset.selectOption('solo-satb');
  await dialog.getByText('歌手音域', { exact: true }).click();
  const custom = dialog.getByRole('checkbox', { name: '女高', exact: true });
  await expect(custom).not.toBeChecked();
  const tryLow = dialog.getByRole('button', { name: '试唱女高最低音' });
  await tryLow.click();
  const wheel = dialog.getByRole('listbox', { name: '女高最低音候选' });
  await wheel.press('ArrowUp');
  await expect(custom).not.toBeChecked();
  await dialog.getByRole('button', { name: '采用 B3' }).click();
  await expect(custom).toBeChecked();
  await expect(tryLow).toBeFocused();
  const low = dialog.getByRole('combobox', { name: '女高最低音' });
  await expect(low).toHaveValue('59');
  await low.click();
  const list = dialog.getByRole('listbox', { name: '女高最低音' });
  await list.getByRole('option', { name: 'C4', exact: true }).click();
  await expect(low).toHaveValue('60');
  await expect(low).toBeFocused();
  await low.press('Enter');
  await low.press('ArrowDown');
  await low.press('Enter');
  await expect(low).toHaveValue('61');
  await expect(dialog.getByRole('combobox', { name: '女高最高音' })).toHaveValue('77');
});

test.describe('touch range settings', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  test('tapping a pitch previews it without committing or overflowing', async ({ page }) => {
    await openScore(page);
    await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).tap();
    await page.getByLabel('合唱编制').selectOption('solo-satb');
    await page.getByText('歌手音域', { exact: true }).tap();
    const trial = page.getByRole('button', { name: '试唱女高最高音' });
    await trial.tap();
    const wheel = page.getByRole('listbox', { name: '女高最高音候选' });
    await wheel.getByRole('option', { name: 'F#5', exact: true }).tap({ timeout: 3500 });
    await expect(page.getByRole('button', { name: '采用 F#5' })).toBeVisible();
    await page.getByRole('button', { name: '取消试唱' }).tap();
    await expect(page.getByRole('checkbox', { name: '女高', exact: true })).not.toBeChecked();
    await expect(page.getByRole('dialog').evaluate(d => d.scrollWidth <= d.clientWidth + 1)).resolves.toBe(true);
  });
});

test('keyboard clear keeps its undo action while focus stays on the same button', async ({ page }) => {
  await openScore(page);
  const bar = await selectFirstBar(page);
  await page.mouse.move(0, 0);
  await bar.getByRole('button', {name: '清空', exact: true}).press('Enter');
  const undo = bar.getByRole('button', {name: '撤销清空', exact: true});
  await expect(undo).toBeFocused();
  await expect.poll(() => undo.locator('i').evaluate(el => el.getAnimations()[0]?.playState)).toBe('paused');
  await page.keyboard.press('Enter');
  await expect(bar).toContainText('2 个音符');
});
