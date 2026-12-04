import { test, expect } from '@playwright/test';
import { openDemoWorkspace, exportedProject } from './workspace-helpers';

test('place symbols on real noteheads, edit words, span beats, undo and reopen', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openDemoWorkspace(page);
  const first = page.locator('[data-testid="score-note"] .abcjs-notehead').first();
  await expect(first).toBeVisible();
  const part = await first.evaluate((el) => el.closest<SVGElement>('[data-part-id]')!.dataset.partId!);
  const notes = page.locator(`[data-part-id="${part}"][data-testid="score-note"] .abcjs-notehead`);
  await page.locator('[data-symbol-tool="text"]').click();
  await first.click();
  const dialog = page.getByRole('dialog', { name: '文本' });
  await dialog.getByRole('textbox').fill('轻轻地唱');
  await dialog.getByRole('button', { name: '写入谱面' }).click();
  await expect(page.locator('[data-coro-symbol="text"]')).toHaveText('轻轻地唱');
  await page.locator('[data-symbol-tool="lyrics"]').click();
  await first.click();
  await page.getByRole('dialog', { name: '歌词' }).getByRole('textbox').fill('归');
  await page.getByRole('button', { name: '写入谱面' }).click();
  await expect(page.locator('.notation svg')).toContainText(['归']);
  await page.locator('[data-symbol-tool="crescendo"]').click();
  await first.click();
  await expect(page.locator('.desk-symbol-status')).toContainText('结束拍');
  await notes.nth(2).click();
  await expect(page.locator('[data-coro-symbol="crescendo"] line')).toHaveCount(2);
  await page.keyboard.press('Escape');
  const withMarks = await exportedProject(page);
  expect(
    withMarks.parts
      .find((p) => p.id === part)
      ?.symbols?.some((m) => m.tool === 'crescendo' && m.endBeat! > m.beat),
  ).toBe(true);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-coro-symbol="crescendo"]')).toHaveCount(0);
  await expect(page.locator('[data-coro-symbol="text"]')).toHaveText('轻轻地唱');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(page.locator('[data-coro-symbol="crescendo"]')).toHaveCount(1);
  await expect(page.locator('.save-status')).toContainText('已保存');
  await page.reload();
  await expect(page.locator('[data-coro-symbol="text"]')).toHaveText('轻轻地唱');
  await expect(page.locator('[data-coro-symbol="crescendo"]')).toHaveCount(1);
  await page.locator('[data-coro-symbol="text"] text').click();
  await page.getByRole('button', { name: '删除记号' }).click();
  await expect(page.locator('[data-coro-symbol="text"]')).toHaveCount(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-coro-symbol="text"]')).toHaveText('轻轻地唱');
  expect(errors).toEqual([]);
});
