import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import type { ScoreProject } from '../../src/lib/types';

export async function openDemoWorkspace(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '打开示例', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Blue Hour', exact: true, level: 1 })).toBeVisible();
}

export async function exportedProject(page: Page): Promise<ScoreProject> {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出', exact: true });
  await dialog.getByRole('button', { name: '更多格式', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Coro 工程 JSON', exact: true }).check();
  const pending = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出文件', exact: true }).click();
  const download = await pending;
  await expect(dialog).toHaveCount(0);
  return JSON.parse(await readFile((await download.path())!, 'utf8'));
}
