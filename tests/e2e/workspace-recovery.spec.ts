import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { encodeLocalState } from '../../src/lib/localCodec';

const key = 'coro.session.v1';
const source = { ...createBlankProject(), title: '原有本机工程' };
const supported = { source, active: 'source', savedAt: source.updatedAt };

async function seedCache(page: Page, raw: string) {
  // Avoid mounting the workbench before seeding, including its pagehide writer.
  await page.goto('/tests/browser-engraving.html');
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw });
  await page.goto('/');
}

test('an unreadable saved document remains untouched until it can be read again', async ({ page }) => {
  const raw = encodeLocalState({
    ...supported,
    active: 'arrangement',
    arrangement: { ...source, id: 'future-arrangement', version: 999 },
  });
  await page.clock.install();
  await seedCache(page, raw);
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();
  await expect(page.getByTestId('score')).toHaveCount(0);
  await page.clock.runFor(750);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(raw);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载原始缓存' }).click();
  expect(await readFile((await (await download).path())!, 'utf8')).toBe(raw);
  await page.getByRole('button', { name: '重新读取缓存' }).click();
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();

  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw: encodeLocalState(supported) });
  await page.getByRole('button', { name: '重新读取缓存' }).click();
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
});

test('opening a blank score backs up the entire damaged cache first', async ({ page }) => {
  const raw = 'coro-z1:4096:@@truncated';
  await seedCache(page, raw);
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '备份缓存并新建空白乐谱' }).click();
  expect(await readFile((await (await download).path())!, 'utf8')).toBe(raw);
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
  await expect(page.getByTestId('score-note')).toHaveCount(0);

  const records = await page.evaluate(async () => {
    const { databaseRequest } = await import('/src/lib/projectDatabase.ts');
    return await databaseRequest('meta', 'readonly', (store) => store.getAll());
  });
  expect(records).toContainEqual(expect.objectContaining({ raw }));
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).not.toBe(raw);
  await page.reload();
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
});

test('supported scores retain extra workspace fields through autosave and reopening from the library', async ({ page }) => {
  const future = { futureWorkspaceMetadata: { labels: ['保留原值'], selected: null } };
  const original = encodeLocalState({ ...supported, ...future });
  await seedCache(page, original);
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
  const readCurrent = () => page.evaluate(async () => {
    const { readWorkspace } = await import('/src/lib/storage.ts');
    return readWorkspace();
  });

  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), key)).not.toBe(original);
  expect(await readCurrent()).toMatchObject(future);
  await page.getByRole('button', { name: '新建空白乐谱' }).click();
  await expect(page.getByRole('heading', { name: '未命名乐谱', level: 1 })).toBeVisible();
  await expect.poll(async () => (await readCurrent())?.source.title).toBe('未命名乐谱');
  expect(await readCurrent()).not.toHaveProperty('futureWorkspaceMetadata');

  await page.getByRole('button', { name: '工程库', exact: true }).click();
  await page.getByRole('dialog', { name: '工程库' }).getByRole('button', { name: /^原有本机工程/ }).click();
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
  await expect.poll(readCurrent).toMatchObject(future);
});
