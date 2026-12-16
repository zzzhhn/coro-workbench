import { expect, test } from '@playwright/test';
import { openDemoWorkspace } from './workspace-helpers';

test('dialog switching restores focus without retaining the previous dialog', async ({ page }) => {
  await openDemoWorkspace(page);
  const libraryTrigger = page.getByRole('button', { name: 'Coro 合声，打开工程库' });
  const library = page.getByRole('dialog', { name: '工程库' });
  const importDialog = page.getByRole('dialog', { name: '导入音频或乐谱' });

  await libraryTrigger.press('Enter');
  const importTrigger = library.getByRole('button', { name: '导入音乐', exact: true });
  await expect(importTrigger).toBeEnabled();
  await importTrigger.press('Enter');
  await expect(importDialog).toBeVisible();
  await expect(page.locator('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
  await expect(libraryTrigger).toBeFocused();

  await libraryTrigger.press('Enter');
  await expect(library).toBeVisible();
  const bounds = await library.boundingBox();
  if (!bounds) throw new Error('Expected a rendered library dialog');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await expect(library).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(page.locator('dialog')).toHaveCount(0);
  await expect(libraryTrigger).toBeFocused();
});

test('reduced motion preserves range cancellation and playback settings focus', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openDemoWorkspace(page);
  const help = page.getByRole('button', { name: '帮助与快捷键' });
  await help.press('Enter');
  await expect(page.getByRole('dialog', { name: '使用与能力边界' })).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await expect(help).toBeFocused();

  const settings = page.getByRole('button', { name: /^播放设置/ });
  const end = page.getByLabel('循环结束小节', { exact: true });
  await settings.press('Space');
  await expect(page.locator('.playback-settings:popover-open')).toHaveCSS('animation-name', 'none');
  const original = await end.inputValue();
  await end.fill('8');
  await end.press('Escape');
  await expect(settings).toBeFocused();
  await settings.press('Space');
  await expect(end).toHaveValue(original);
  await page.getByRole('button', { name: '关闭播放设置' }).click();
  await expect(settings).toBeFocused();
});
