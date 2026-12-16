import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { createBlankProject } from '../../src/lib/demo';
import type { WorkspaceState } from '../../src/lib/storage';

const personal = createBlankProject();
personal.id = 'audition-switch-shared-id';
personal.title = '个人工程最近修改';
personal.parts[0].notes = [{ id: 'first', start: 0, duration: 1, midi: 67, velocity: .8, lyric: '保留我的歌词' }];
const incoming = structuredClone(personal);
incoming.title = '来自另一台电脑的版本';
incoming.parts[0].notes[0].lyric = '导入版本歌词';
const pinned = { ...structuredClone(personal), id: 'independent-audition', title: '固定试听测试谱' };
const key = 'coro.session.v1';

function workspace(source: typeof personal): WorkspaceState {
  return { source, active: 'source', savedAt: source.updatedAt };
}
function bundle(state: WorkspaceState) {
  return Buffer.from(zipSync({
    'manifest.json': strToU8(JSON.stringify({ format: 'coro-bundle', version: 1, workspace: state, assets: [], omissions: [] })),
  }));
}
async function openPinned(page: Page, raw: string) {
  const archive = bundle(workspace(pinned));
  const sha256 = createHash('sha256').update(archive).digest('hex');
  await page.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
  }, { key, raw });
  await page.route('**/api/**', (route) => route.fulfill({
    json: new URL(route.request().url()).pathname === '/api/projects' ? { projects: [] } : { status: 'ok', engines: {} },
  }));
  await page.route('**/output/auditions/switch-safety.coro', (route) => route.fulfill({ status: 200, body: archive }));
  await page.goto(`/?${new URLSearchParams({ audition: '/output/auditions/switch-safety.coro', sha256, doc: 'source' })}`);
  await expect(page.getByRole('heading', { name: pinned.title, level: 1 })).toBeVisible();
}
async function importFromLibrary(page: Page) {
  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('button', { name: '导入音乐', exact: true }).click();
  await page.getByLabel('选择音乐文件').setInputFiles({
    name: 'other-computer.coro', mimeType: 'application/zip', buffer: bundle(workspace(incoming)),
  });
  await page.getByRole('button', { name: '导入乐谱', exact: true }).click();
}

test('importing a matching project ID from audition preserves the last personal draft', async ({ page }) => {
  await openPinned(page, JSON.stringify(workspace(personal)));
  await importFromLibrary(page);
  await expect(page.getByRole('heading', { name: incoming.title, level: 1 })).toBeVisible();
  await expect(page.locator('.save-status')).toHaveText('已保存');
  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('button', { name: '命名版本', exact: true }).click();
  const backup = page.getByRole('button', { name: /试听切换前的原工程.*个人工程最近修改/ });
  await expect(backup).toBeVisible();
  await backup.click();
  await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeVisible();
  await page.getByTestId('score-note').first().locator('.abcjs-notehead').first().click();
  await expect(page.getByLabel('音符歌词')).toHaveValue('保留我的歌词');
});

test('audition cannot replace an unreadable personal cache through import', async ({ page }) => {
  const unreadable = 'unknown-personal-cache-format';
  await openPinned(page, unreadable);
  await importFromLibrary(page);
  await expect(page.locator('.toast')).toContainText('请先回到工程并恢复原有缓存');
  await expect(page.getByRole('dialog').getByRole('heading', { name: '导入音频或乐谱' })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(unreadable);
  expect(new URL(page.url()).searchParams.has('audition')).toBe(true);
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('button', { name: '回到工程', exact: true }).click();
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(unreadable);
});
