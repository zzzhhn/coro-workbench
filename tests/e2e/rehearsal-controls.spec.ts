import { expect, test, type Page } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject } from './workspace-helpers';

async function openScore(page: Page, voices = 2) {
  const source = createBlankProject();
  source.parts = Array.from({ length: voices }, (_, i) => ({ ...source.parts[0], id: `p${i}`, name: `分谱 ${i + 1}`,
    shortName: `S${i + 1}`, notes: [{ id: `n${i}`, midi: 60 + i % 12, start: 0, duration: 16, velocity: .7 }] }));
  await page.addInitScript(source => localStorage.setItem('coro.session.v1',
    JSON.stringify({ source, active: 'source', savedAt: source.updatedAt })), source);
  await page.goto('/');
  await expect(page.getByTestId('score-note').first()).toBeVisible();
}

test('BPM accepts direct decimal entry; Escape, invalid text and a cancelled drag never edit history', async ({ page }) => {
  await openScore(page);
  const field = page.getByRole('spinbutton', { name: '播放速度 BPM' });
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await field.click();
  await expect(field).toBeFocused();
  await field.fill('74.25');
  await field.press('Escape');
  await expect(field).toHaveValue('100');
  await field.fill('1oops2');
  await field.press('Tab');
  await expect(field).toHaveValue('100');
  await expect(undo).toBeDisabled();
  const box = (await page.locator('.scrub-field__handle').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 48, y, { steps: 6 });
  await expect(field).not.toHaveValue('100');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(field).toHaveValue('100'); await expect(undo).toBeDisabled();
  await field.fill('74.25'); await field.press('Enter');
  expect((await exportedProject(page)).tempo).toBe(74.25);
  await field.fill('300'); await field.press('Tab'); await expect(field).toHaveValue('240');
  await field.fill('15'); await field.press('Enter'); await expect(field).toHaveValue('30');
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y, { steps: 5 });
  await page.mouse.up(); await expect(field).not.toHaveValue('30');
  await undo.click(); await expect(field).toHaveValue('30');
});

test('committing tempo while playing retains the current passage and advances at the new speed', async ({ page }) => {
  await openScore(page);
  const jump = page.getByRole('spinbutton', { name: '跳转小节' });
  await jump.fill('2'); await jump.press('Enter');
  await page.getByRole('button', { name: '播放', exact: true }).click();
  const pause = page.getByRole('button', { name: '暂停', exact: true });
  await expect(pause).toBeVisible();
  const field = page.getByRole('spinbutton', { name: '播放速度 BPM' });
  await field.fill('180'); await field.press('Enter');
  await expect(pause).toBeVisible(); await expect(field).toHaveValue('180');
  await expect(page.locator('.position-display strong')).toHaveText(/^0[3-8]:/, { timeout: 3500 });
  await pause.click();
});

test('long part list stays on screen and changing a view leaves the mix untouched', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await openScore(page, 32);
  const scope = page.getByRole('combobox', { name: '谱面声部' });
  await scope.focus(); await scope.press('ArrowDown'); await scope.press('End');
  const menu = page.getByRole('listbox', { name: '谱面声部' });
  await expect(menu).toBeVisible();
  const fits = await menu.evaluate(el => {
    const box = el.parentElement!.getBoundingClientRect();
    return el.parentElement!.scrollHeight > box.height && box.right <= innerWidth && box.left >= 0 && box.bottom <= innerHeight;
  });
  expect(fits).toBe(true);
  await scope.press('Escape'); await expect(scope).toHaveText('完整总谱');
  await scope.press('Enter'); await scope.press('End'); await scope.press('Enter');
  await expect(scope).toHaveText('分谱 32');
  await expect(page.locator('.notation [data-part-id="p31"]').first()).toBeVisible();
  expect((await exportedProject(page)).parts.every(part => !part.solo && !part.muted)).toBe(true);
});

test('tool hints follow keyboard focus without taking the focus or selecting a tool', async ({ page }) => {
  await openScore(page);
  const region = page.getByRole('group', { name: '谱面操作' });
  const select = region.getByRole('button', { name: '选择', exact: true });
  await page.keyboard.press('Tab'); await select.focus();
  await expect(page.getByRole('tooltip')).toContainText('框选小节');
  await select.press('Tab');
  const bar = region.getByRole('button', { name: '小节线' });
  await expect(bar).toBeFocused(); await expect(page.getByRole('tooltip')).toContainText('插入空小节');
  await bar.press('Escape'); await expect(page.getByRole('tooltip')).toHaveCount(0);
  const slur = page.getByRole('button', { name: '圆滑线', exact: true });
  await slur.focus(); await expect(page.getByRole('tooltip')).toContainText('同一谱表');
  const voice = page.getByRole('button', { name: '声部 2', exact: true });
  await voice.focus(); await expect(page.getByRole('tooltip')).toContainText('后续输入');
  await expect(voice).toHaveAttribute('aria-pressed', 'false');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await region.getByRole('button', { name: '抓手平移' }).click();
  await expect(region.getByRole('button', { name: '抓手平移' })).toHaveAttribute('aria-pressed', 'true');
});

test('touching a palette tool selects it; holding another only explains it', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage(); await openScore(page);
    await page.getByRole('button', { name: '谱面工具箱', exact: true }).tap();
    const group = page.getByRole('group', { name: '谱面操作' });
    const hand = group.getByRole('button', { name: '抓手平移' });
    await hand.tap();
    await expect(page.getByTestId('score-scroll')).toHaveAttribute('data-paper-tool', 'pan');
    await page.getByRole('button', { name: '谱面工具箱', exact: true }).tap();
    await expect(hand).toHaveAttribute('aria-pressed', 'true');
    const tool = group.getByRole('button', { name: '小节线' });
    const box = (await tool.boundingBox())!;
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await expect(page.getByRole('tooltip')).toContainText('空小节');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(hand).toHaveAttribute('aria-pressed', 'true');
  } finally { await context.close(); }
});
