import { expect, test } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject } from './workspace-helpers';

test('visible automatic rests preview and materialize only after confirmation', async ({ page }) => {
  const original = createBlankProject();
  original.title = '自动补空休止';
  const grand = original.parts[0];
  grand.staves = [{ number: 1, clef: 'treble' }, { number: 2, clef: 'bass' }];
  grand.notes = [
    { id: 'upper', staff: 1, voice: '1', midi: 72, start: 0, duration: 4, velocity: 0.7 },
    { id: 'lower-first', staff: 2, voice: '5', midi: 52, start: 4, duration: 1, velocity: 0.7 },
    { id: 'lower-last', staff: 2, voice: '5', midi: 55, start: 6, duration: 1, velocity: 0.7 },
    { id: 'lower-secondary', staff: 2, voice: '6', midi: 45, start: 6, duration: 1, velocity: 0.6 },
  ];
  await page.goto('/tests/browser-review.html');
  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('button', { name: '导入音乐', exact: true }).click();
  await page.getByLabel('选择音乐文件').setInputFiles({
    name: 'written-rest-score.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(original)),
  });
  await page.getByRole('button', { name: '导入乐谱', exact: true }).click();
  await expect(page.getByRole('heading', { name: original.title, exact: true, level: 1 })).toBeVisible();

  const undo = page.getByRole('button', { name: '撤销', exact: true });
  const opening = page.getByTestId('score-written-rest').and(page.locator('[data-start="0"]'));
  const ordinary = page.getByTestId('score-written-rest').and(page.locator('[data-start="5"]'));
  const palette = page.getByRole('complementary', { name: '音符工具箱' });
  const preview = page.locator('.entry-preview-system [data-entry-preview-start="0"]');
  const wholeRest = opening.locator('path[data-name="rests.whole"]');
  // The lower secondary voice is completely empty here. Its spacer has no editable target.
  await expect(opening).toHaveCount(1);
  await expect(opening).not.toHaveAttribute('data-note-id');
  await expect(ordinary).toHaveCount(1);
  await expect(page.getByTestId('score-note').and(page.locator('[data-start="0"].abcjs-rest'))).toHaveCount(0);
  await expect(undo).toBeDisabled();
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  const snapshot = await page.evaluate(() => localStorage.getItem('coro.session.v1'));
  expect(snapshot).toBeTruthy();

  await wholeRest.click();
  await expect(page.getByRole('group', { name: '休止符快捷轮盘' })).toBeVisible();
  await palette.getByRole('button', { name: '输入四分音符', exact: true }).hover();
  await expect(preview.locator('path.abcjs-notehead')).toBeVisible();
  await expect(preview).toHaveAttribute('data-entry-preview-duration', '1');
  await palette.getByRole('button', { name: '输入二分休止符', exact: true }).hover();
  await expect(preview.locator('path[data-name="rests.half"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(wholeRest).toBeVisible();
  await expect(undo).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('coro.session.v1'))).toBe(snapshot);

  await page.keyboard.press('Digit3');
  const pitched = page.getByTestId('score-note').and(page.locator('.selected-note[data-start="0"]'));
  await expect(pitched.locator('path.abcjs-notehead')).toBeVisible();
  const pitchedScore = await exportedProject(page);
  const added = pitchedScore.parts[0].notes.find(note => !grand.notes.some(found => found.id === note.id));
  expect(added).toMatchObject({ midi: 48, start: 0, duration: 1, staff: 2, voice: '5', origin: 'manual' });
  expect(pitchedScore.parts[0].notes.filter(note => note.id !== added?.id)).toEqual(grand.notes);
  await undo.click();
  await expect(wholeRest).toBeVisible();
  await expect(undo).toBeDisabled();

  await ordinary.locator('path[data-name="rests.quarter"]').click();
  const wheel = page.getByRole('group', { name: '休止符快捷轮盘' });
  await wheel.getByRole('button', { name: '时值', exact: true }).click();
  await wheel.getByRole('button', { name: '改为八分休止符' }).click();
  await expect(wheel.getByRole('button', { name: '改为八分休止符' })).toHaveAttribute('aria-pressed', 'true');
  const restedScore = await exportedProject(page);
  const insertedRest = restedScore.parts[0].notes.find(note => !grand.notes.some(found => found.id === note.id));
  expect(insertedRest).toMatchObject({ midi: null, start: 5, duration: 0.5, staff: 2, voice: '5', origin: 'manual' });
  expect(restedScore.parts[0].notes.filter(note => note.id !== insertedRest?.id)).toEqual(grand.notes);
  await undo.click();
  await expect(ordinary.locator('path[data-name="rests.quarter"]')).toBeVisible();
  await expect(undo).toBeDisabled();
  expect((await exportedProject(page)).parts).toEqual(original.parts);
});
