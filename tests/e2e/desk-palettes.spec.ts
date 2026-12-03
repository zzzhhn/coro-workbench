import { expect, test } from '@playwright/test';
import { openDemoWorkspace } from './workspace-helpers';

test('desktop score has paired duration keys at left, notation symbols at right and accessible arrangement versions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  await page.getByRole('button', { name: '生成阿卡贝拉谱', exact: true }).click();
  for (const name of ['收起声部面板', '收起编辑面板']) {
    const toggle = page.getByRole('button', { name, exact: true });
    if (await toggle.isVisible()) await toggle.click();
  }
  const paper = page.getByTestId('score-scroll');
  const bounds = (await paper.boundingBox())!;
  const left = page.getByRole('complementary', { name: '音符工具箱' });
  const right = page.locator('.reading-palette');
  await expect(left.getByRole('heading', { name: '写谱' })).toBeVisible();
  await expect(right.getByRole('heading', { name: '谱面标记' })).toBeVisible();
  const leftBox = (await left.boundingBox())!,
    rightBox = (await right.boundingBox())!;
  expect(bounds.width).toBeGreaterThan(page.viewportSize()!.width * 0.7);
  expect(leftBox.width).toBeLessThan(rightBox.width);
  expect(leftBox.x + leftBox.width).toBeCloseTo(bounds.x, 0);
  expect(rightBox.x).toBeCloseTo(bounds.x + bounds.width, 0);
  await expect(left.getByRole('group', { name: '音符输入工具' }).getByRole('button')).toHaveCount(14);
  await expect(right.locator('[data-symbol-group]')).toHaveCount(11);
  await page.getByLabel('编配版本与试听', { exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole('region', { name: '编配版本与试听' })).toBeVisible();
  expect((await paper.boundingBox())!.height).toBe(bounds.height);
});

test('on a phone both toolboxes share a drawer and return the score to full width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemoWorkspace(page);
  const toggle = page.getByRole('button', { name: '谱面工具箱', exact: true });
  const paper = page.getByTestId('score-scroll');
  const bounds = (await paper.boundingBox())!;
  expect(bounds.width).toBeGreaterThanOrEqual(385);
  const selector = page.getByRole('group', { name: '选择谱面工具栏' });
  const entry = selector.getByRole('button', { name: '写谱', exact: true });
  const marks = selector.getByRole('button', { name: '谱面标记', exact: true });
  const note = page.getByRole('button', { name: '输入四分音符', exact: true });
  const lyric = page.locator('[data-symbol-tool="lyrics"]');

  await toggle.click();
  await expect(entry).toBeFocused();
  await expect(note).toBeVisible();
  await expect(lyric).toBeHidden();
  await marks.click();
  await expect(lyric).toBeVisible();
  await expect(note).toBeHidden();
  await lyric.click();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.desk-symbol-status')).toContainText('歌词');
  await toggle.click();
  await expect(marks).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(lyric).toBeHidden();

  await toggle.click();
  await entry.click();
  await page.getByRole('button', { name: '输入八分休止符', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.desk-symbol-status')).toHaveCount(0);
  await expect(page.getByRole('status', { name: '鼠标放音' })).toContainText('点谱放休止符');
  expect((await paper.boundingBox())!.height).toBe(bounds.height);
});
