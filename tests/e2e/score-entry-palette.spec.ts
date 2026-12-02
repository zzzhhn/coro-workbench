import { expect, test, type Page } from '@playwright/test';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';

const palette = (page: Page) => page.getByRole('complementary', { name: '音符工具箱' });
const tool = (page: Page, name: string) => palette(page).getByRole('button', { name, exact: true });
const cue = (page: Page, name: string) => page.getByRole('status', { name, exact: true });

async function openBlank(page: Page) {
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '新建空白乐谱' }).click();
  await expect(page.getByTestId('score').locator('svg').first()).toHaveAttribute('aria-label', /^未命名乐谱/);
}

test('the writing palette labels paired note and rest values and groups spans and voices', async ({ page }) => {
  await openDemoWorkspace(page);
  const left = palette(page);
  await expect(left.getByRole('heading', { name: '写谱', exact: true })).toBeVisible();
  await expect(left.getByRole('button')).toHaveCount(25);
  await expect(tool(page, '选择')).toHaveAttribute('aria-pressed', 'true');
  const input = left.getByRole('group', { name: '音符输入工具' });
  await expect(input.locator('.entry-label > span')).toHaveText(['音符', '时值', '休止']);
  const values = input.locator('.entry-duration-value');
  await expect(values).toHaveText(['1', '1/2', '1/4', '1/8', '1/16', '1/32', '1/64']);
  const rows = input.locator('.entry-duration-row').filter({ has: page.getByRole('button') });
  await expect(rows).toHaveCount(7);
  for (const row of await rows.all()) {
    const note = (await row.locator('.duration-button').boundingBox())!;
    const value = (await row.locator('.entry-duration-value').boundingBox())!;
    const rest = (await row.locator('.rest-button').boundingBox())!;
    expect(note.y).toBe(rest.y);
    expect(note.x + note.width).toBeLessThan(value.x);
    expect(value.x + value.width).toBeLessThan(rest.x);
  }
  await expect(left.getByRole('group', { name: '连音' }).getByRole('button')).toHaveCount(3);
  await expect(left.getByRole('group', { name: '记谱声部' }).getByRole('button')).toHaveCount(4);
});

test('left palette sets note and rest duration directly and preserves the step-entry voice', async ({ page }) => {
  await openBlank(page);
  await page.keyboard.press('Shift+Digit6');
  await expect(cue(page, '鼠标放音')).toContainText('点谱放休止符');
  await expect(tool(page, '输入三十二分休止符')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Digit7');
  await expect(cue(page, '鼠标放音')).toContainText('点谱放音');
  await expect(tool(page, '输入六十四分音符')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('n');
  await expect(cue(page, '逐步输入')).toContainText('A–G 写入');
  await page.keyboard.press('s');
  await expect(cue(page, '逐步输入')).toBeVisible();
  await page.keyboard.press('Alt+Digit2');
  await expect(tool(page, '声部 2')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('c');
  await tool(page, '输入三十二分休止符').click();
  await expect(cue(page, '逐步输入')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tool(page, '选择')).toHaveAttribute('aria-pressed', 'true');
  const score = await exportedProject(page);
  expect(score.parts[0].notes.map(({ midi, duration, voice }) => [midi, duration, voice]))
    .toEqual([[60, 1 / 16, '2'], [null, 1 / 8, '2']]);
});

test('the left palette ties a selected note and supports two-click lines and triplets', async ({ page }) => {
  await openBlank(page);
  await page.keyboard.press('n');
  for (const key of ['Digit3', 'c', 'c', 'Digit4', 'd', 'e', 'f']) await page.keyboard.press(key);
  await page.keyboard.press('Escape');
  const heads = page.getByTestId('score-note').locator('path.abcjs-notehead');
  const headAt = (start: number) => page.locator(`[data-testid="score-note"][data-start="${start}"] path.abcjs-notehead`);
  await expect(heads).toHaveCount(5);
  await expect(page.locator('[data-testid="score-note"].abcjs-v0 path.abcjs-notehead')).toHaveCount(5);
  await headAt(0).click();
  await tool(page, '延音线').click();
  await expect(page.locator('.toast')).toContainText('已添加延音线');
  await expect(tool(page, '选择')).toHaveAttribute('aria-pressed', 'true');
  await tool(page, '延音线').click();
  await expect(page.locator('.toast')).toContainText('已移除延音线');
  await page.keyboard.press('Escape');

  await tool(page, '延音线').click();
  await headAt(0).click();
  await expect(cue(page, '延音线')).toContainText('点选末音');
  await headAt(1).click();
  await expect(page.locator('.toast')).toContainText('已添加延音线');

  await page.keyboard.press('s');
  await expect(tool(page, '圆滑线')).toHaveAttribute('aria-pressed', 'true');
  await headAt(2).click();
  await headAt(3).click();
  await expect(page.locator('.toast')).toContainText('已添加圆滑线');

  await tool(page, '三连音').click();
  await headAt(2).click();
  await headAt(3).click();
  await expect(page.locator('.notation .abcjs-triplet').first()).toBeVisible();
  const score = await exportedProject(page);
  const notes = score.parts[0].notes;
  expect(notes[0].tieTo).toBe(notes[1].id);
  expect(notes[2].slurTo).toBe(notes[4].id);
  expect(notes.slice(2).map(({ duration }) => duration)).toEqual(Array(3).fill(1 / 3));
});

test('barline requires a printed boundary, the magnifier changes scale and the hand scrolls', async ({ page }) => {
  await openDemoWorkspace(page);
  const head = page.locator('[data-testid="score-note"][data-part-id="flute"] path.abcjs-notehead').first();
  const before = await exportedProject(page);
  await page.keyboard.press('b');
  await expect(tool(page, '小节线')).toHaveAttribute('aria-pressed', 'true');
  await head.click();
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toBeDisabled();
  await expect(page.getByTestId('placement-ghost')).toHaveCount(0);
  const stroke = page.locator('.abcjs-bar.abcjs-m0.abcjs-v0 path[data-name="bar"]').first();
  const boundary = (await stroke.boundingBox())!;
  const x = boundary.x + boundary.width / 2, y = boundary.y + boundary.height / 2;
  await page.mouse.move(x, y);
  await expect(page.getByTestId('placement-ghost')).toContainText('在第 1 小节后插入空小节');
  await page.mouse.click(x, y);
  await expect(page.locator('.toast')).toContainText('已在第 1 小节后插入一个空小节');
  const inserted = await exportedProject(page);
  expect(inserted.measures).toBe(before.measures + 1);
  const nextNote = before.parts[0].notes.find(note => note.start >= 4)!;
  expect(inserted.parts[0].notes.find(note => note.id === nextNote.id)?.start).toBe(nextNote.start + 4);
  await undo.click();

  const paper = page.locator('.score-paper');
  await tool(page, '放大镜').click();
  await paper.locator('h2').click();
  await expect(paper).toHaveCSS('width', /px/);
  await expect(paper).toHaveAttribute('style', /width: 110%/);
  await paper.locator('h2').click({ modifiers: ['Shift'] });
  await expect(paper).toHaveAttribute('style', /width: 100%/);

  await page.getByRole('combobox', { name: '每段显示小节' }).selectOption('all');
  await tool(page, '抓手平移').click();
  const scroller = page.getByTestId('score-scroll');
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  const area = (await scroller.boundingBox())!;
  const panX = area.x + area.width / 2;
  const panY = area.y + area.height * 0.6;
  await page.mouse.move(panX, panY);
  await page.mouse.down();
  await page.mouse.move(panX, panY - 180, { steps: 8 });
  await page.mouse.up();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  await page.keyboard.press('Escape');
  await expect(tool(page, '选择')).toHaveAttribute('aria-pressed', 'true');
});
