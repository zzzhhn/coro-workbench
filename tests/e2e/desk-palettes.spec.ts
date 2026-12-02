import { expect, test } from '@playwright/test';
import { openDemoWorkspace } from './workspace-helpers';

test('arrangement tools sit beside the manuscript and opening note input preserves the reading area', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '生成阿卡贝拉', exact: true }).click();
  await page.getByRole('button', { name: '生成阿卡贝拉谱', exact: true }).click();
  for (const name of ['收起声部面板', '收起编辑面板']) {
    const toggle = page.getByRole('button', { name, exact: true });
    if (await toggle.isVisible()) await toggle.click();
  }
  const paper = page.getByTestId('score-scroll');
  const bounds = await paper.boundingBox();
  expect(bounds!.height).toBeGreaterThan(520);
  const entry = page.getByRole('button', { name: '音符输入', exact: true });
  await entry.click();
  const tools = await page.getByRole('group', { name: '音符输入工具' }).boundingBox();
  const versions = await page.getByRole('region', { name: '编配版本与试听' }).boundingBox();
  expect(tools!.x + tools!.width).toBeLessThanOrEqual(bounds!.x + 1);
  expect(versions!.x).toBeGreaterThanOrEqual(bounds!.x + bounds!.width - 1);
  expect((await paper.boundingBox())!.height).toBe(bounds!.height);
  await page.getByRole('button', { name: '鼠标放音', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(entry).toHaveAttribute('aria-expanded', 'false');
});

test('on a narrow score the same tools open on demand and return keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemoWorkspace(page);
  const toggle = page.getByRole('button', { name: '谱面工具箱', exact: true });
  const paper = page.getByTestId('score-scroll');
  const bounds = await paper.boundingBox();
  expect(bounds!.width).toBeGreaterThanOrEqual(385);
  await toggle.click();
  await page.getByRole('button', { name: '音符输入', exact: true }).click();
  await expect(page.getByRole('button', { name: '鼠标放音' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect((await paper.boundingBox())!.height).toBe(bounds!.height);
});
