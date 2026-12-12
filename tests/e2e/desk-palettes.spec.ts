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

test('a keyboard user can change editions, jump to a measure and return from either panel', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  await page.getByRole('button', { name: '生成阿卡贝拉谱', exact: true }).click();
  const timbre = page.getByLabel('背景试听音色');
  await expect(timbre).toBeInViewport({ratio: 1});
  const versions = page.getByRole('tablist', { name: '乐谱版本' });
  const source = versions.getByRole('tab', { name: '原曲总谱' });
  const arrangement = versions.getByRole('tab', { name: '阿卡贝拉谱' });
  await arrangement.press('ArrowLeft');
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute('aria-selected', 'true');
  await expect(arrangement).toHaveAttribute('tabindex', '-1');
  await source.press('End');
  await expect(arrangement).toBeFocused();
  await expect(arrangement).toHaveAttribute('aria-selected', 'true');
  const jump = page.getByRole('spinbutton', { name: '跳转小节' });
  await jump.fill('3');
  await jump.press('Enter');
  const cue = page.locator('.score-jump-region');
  await expect(cue).toHaveAttribute('data-measure', '3');
  await expect(cue).toHaveCSS('animation-name', 'none');
  await expect(cue).toHaveCount(0);
  for (const panel of ['声部', '编辑']) {
    const collapse = page.getByRole('button', { name: '收起' + panel + '面板' });
    if (await collapse.isVisible()) await collapse.click();
    const toggle = page.getByRole('button', { name: '显示' + panel + '面板' });
    await toggle.press('Enter');
    const close = page.getByRole('button', { name: '关闭' + panel + '面板' });
    await expect(close).toBeFocused();
    await close.press('Enter');
    await expect(toggle).toBeFocused();
  }
});

test('at tablet width the notation menu belongs to the open drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openDemoWorkspace(page);
  const toggle = page.getByRole('button', { name: '谱面工具箱', exact: true });
  await toggle.click();
  await page.getByRole('button', { name: '谱面标记', exact: true }).click();
  await page.getByRole('combobox', { name: '跳到分类' }).click();
  await page.getByRole('listbox').getByRole('option', { name: '调号', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const group = page.getByRole('button', { name: '调号', exact: true });
  await expect(group).toBeFocused();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
});
