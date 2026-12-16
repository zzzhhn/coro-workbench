import { expect, test, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { arrangeForVoices } from '../../src/lib/arrange';
import { encodeWav } from '../../src/lib/audio';
import { createBlankProject } from '../../src/lib/demo';
import { createProjectBundle, unpackProjectArchive } from '../../src/lib/projectBundle';
import type { WorkspaceState } from '../../src/lib/storage';

const source = createBlankProject();
source.id = 'shared-source-id';
source.title = '便携包原谱';
source.parts[0].notes = [
  { id: 'bundle-note', start: 0, duration: 2, midi: 67, velocity: 0.75, lyric: '包内版本' },
];
const arrangement = arrangeForVoices(source, {
  preset: 'solo-satb',
  style: 'pop',
  difficulty: 'medium',
  percussion: false,
  transpose: 0,
});
arrangement.title = '便携包编配';
arrangement.arrangement!.options.engine = 'groove';
arrangement.arrangement!.options.groovePhrasing = 'pulse';
const comparison = structuredClone(arrangement);
comparison.id = 'comparison-groove';
comparison.title = '对照编配';
comparison.arrangement!.options.sopranoEnsemble = 'choir';
const bundle: WorkspaceState = {
  source,
  arrangement,
  comparison,
  active: 'source',
  savedAt: new Date().toISOString(),
};
const personal = { ...structuredClone(source), title: '用户当前工程' };

const directory = 'output/auditions/';
const filename = `本机试听（测试 ${randomUUID()}）.coro`;
const invalidFile = `缺少素材 ${randomUUID()}.coro`;
let hash: string;
let invalidHash: string;

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function url(name = filename, sha256 = hash, doc = 'arrangement') {
  return `/?${new URLSearchParams({ audition: `/${directory}${name}`, sha256, doc })}`;
}
async function seedWorkspace(page: Page) {
  await page.addInitScript((score) => {
    if (!localStorage.getItem('coro.session.v1'))
      localStorage.setItem(
        'coro.session.v1',
        JSON.stringify({
          source: score,
          active: 'source',
          savedAt: '2026-11-01T00:00:00Z',
        }),
      );
  }, personal);
}

test.beforeAll(async () => {
  await mkdir(directory, { recursive: true });
  const samples = new Float32Array(32000);
  const wav = encodeWav({
    numberOfChannels: 1,
    sampleRate: 8000,
    length: samples.length,
    getChannelData: () => samples,
  } as AudioBuffer);
  const audioUrl = URL.createObjectURL(new Blob([Uint8Array.from(wav)], { type: 'audio/wav' }));
  const originalAudio = { url: audioUrl, name: 'fixture.wav', duration: 4, offsetSeconds: 0, tempo: 100 };
  const bytes = await createProjectBundle(
    {
      ...bundle,
      source: { ...source, originalAudio },
      arrangement: { ...arrangement, originalAudio },
    },
    false,
  ).finally(() => URL.revokeObjectURL(audioUrl));
  hash = digest(bytes);
  await writeFile(directory + filename, bytes);
  const incomplete = structuredClone(bundle);
  incomplete.source.originalAudio = {
    url: 'bundle:assets/asset-1.wav',
    name: 'missing.wav',
    duration: 4,
    offsetSeconds: 0,
    tempo: 100,
  };
  const malformed = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({
        format: 'coro-bundle',
        version: 1,
        workspace: incomplete,
        assets: [],
        omissions: [],
      }),
    ),
  });
  invalidHash = digest(malformed);
  await writeFile(directory + invalidFile, malformed);
});
test.afterAll(async () => {
  await Promise.all([filename, invalidFile].map((name) => rm(directory + name, { force: true })));
});

test('verified portable audition opens the requested document, edits a copy, and returns to the saved project', async ({
  page,
}) => {
  await seedWorkspace(page);
  await page.goto(url());
  await expect(page.getByRole('heading', { name: source.title, level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(`${source.title} · ${filename.slice(0, -5)} | Coro`);
  await expect(page.getByRole('tab', { name: /阿卡贝拉/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('每段显示小节')).toHaveValue('all');
  await expect(page.getByLabel('背景试听音色')).toHaveValue('original');
  await page.getByRole('button', { name: '重新编配', exact: true }).click();
  await expect(page.getByRole('button', { name: '重新生成编配', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await expect(page.getByText('固定试听 · 已核验', { exact: true })).toBeVisible();
  await expect(page.locator('.audition-identity')).toContainText(filename.slice(0, -5));
  await page.getByRole('tab', { name: '原曲总谱', exact: true }).click();
  await expect(page.getByText('已切换到包内原谱', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /阿卡贝拉/ }).click();
  await page.getByTitle('编辑工程信息').click();
  await page.getByLabel('乐谱标题').fill('试听编配改稿');
  await page.getByRole('button', { name: '关闭对话框' }).click();
  await expect(page.getByText('试听副本 · 已修改', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('radio', { name: '便携工程 .coro', exact: true }).check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出文件', exact: true }).click();
  const entries = await unpackProjectArchive(await readFile((await (await download).path())!));
  const exported = JSON.parse(strFromU8(entries['manifest.json']));
  expect(exported.workspace.arrangement.title).toBe('试听编配改稿');
  expect(exported.workspace.arrangement.arrangement.options).toEqual(arrangement.arrangement!.options);
  expect(exported.workspace.comparison.title).toBe(comparison.title);
  expect(exported.workspace.comparison.arrangement.options).toEqual(comparison.arrangement!.options);
  expect(exported.workspace.comparison.parts).toEqual(comparison.parts);
  expect(exported.workspace.source.id).not.toBe(personal.id);
  expect(exported.assets).toHaveLength(1);
  expect(exported.workspace.source.originalAudio.url).toMatch(/^bundle:assets\//);

  await page.getByRole('button', { name: '回到工程', exact: true }).click();
  await page.getByRole('button', { name: '保存副本并返回', exact: true }).click();
  await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('audition')).toBe(false);
  await expect(page).toHaveTitle(`${personal.title} | Coro`);
  await page.getByRole('button', { name: 'Coro 合声，打开工程库', exact: true }).click();
  await page.getByRole('button', { name: '命名版本', exact: true }).click();
  await expect(page.getByRole('button', { name: /^试听副本/ })).toBeVisible();
  await page.goto(url(filename, hash, 'source'));
  await expect(page.getByRole('tab', { name: '原曲总谱', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByText('固定试听 · 已核验', { exact: true })).toBeVisible();
});

test('a mismatch or missing bundled asset keeps the saved workspace closed until the user returns', async ({
  page,
}) => {
  await seedWorkspace(page);
  for (const [path, error] of [
    [url(filename, '0'.repeat(64)), 'SHA‑256'],
    [url(invalidFile, invalidHash), '缺少原音频素材'],
    [url(`not-present-${randomUUID()}.coro`), '找不到这份本地试听工程'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText(error);
    await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeHidden();
    await page.getByRole('button', { name: '回到工程', exact: true }).click();
    await expect(page.getByRole('heading', { name: personal.title, level: 1 })).toBeVisible();
  }
});

test('an unreadable regular workspace remains isolated during audition and on return', async ({ page }) => {
  const raw = 'coro-z1:4096:@@broken-workspace';
  await page.addInitScript((raw) => localStorage.setItem('coro.session.v1', raw), raw);
  await page.goto(url());
  await expect(page.getByText('固定试听 · 已核验', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '回到工程', exact: true }).click();
  await expect(page.getByRole('heading', { name: '无法打开已保存的工程' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('audition')).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => localStorage.getItem('coro.session.v1'))).toBe(raw);
});

test('returning from an audition without a saved workspace opens the import entry', async ({ page }) => {
  await page.goto(url());
  await expect(page.getByText('固定试听 · 已核验', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '回到工程', exact: true }).click();
  await expect(page.getByRole('button', { name: '导入乐谱或音频', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('audition')).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => localStorage.getItem('coro.session.v1'))).toBeNull();
});

test('a local audition rejects external URLs and does not follow file redirects', async ({ page }) => {
  await seedWorkspace(page);
  let redirected = false;
  await page.route('https://example.invalid/**', (route) => {
    redirected = true;
    return route.abort();
  });
  const external = new URLSearchParams({ audition: 'https://example.invalid/score.coro', sha256: hash });
  await page.goto(`/?${external}`);
  await expect(page.getByRole('alert')).toContainText('试听链接需要本地便携工程');
  await page.route('**/output/auditions/**', (route) =>
    route.fulfill({
      status: 302,
      headers: { location: 'https://example.invalid/score.coro' },
    }),
  );
  await page.goto(url());
  await expect(page.getByRole('alert')).toContainText('无法读取这份本地试听工程');
  expect(redirected).toBe(false);
});
