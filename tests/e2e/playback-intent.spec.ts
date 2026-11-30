import { expect, test, type Page } from '@playwright/test';
import { createDemoProject } from '../../src/lib/demo';

type PendingMedia = { media: HTMLMediaElement; resolve: () => void; reject: (error: Error) => void };
declare global {
  interface Window {
    pendingMedia: PendingMedia[];
    mediaPauses: number;
    mixerTargets: number[];
  }
}

async function openWithDelayedMedia(page: Page) {
  await page.addInitScript(() => {
    window.pendingMedia = [];
    window.mediaPauses = 0;
    const nativePause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      return new Promise<void>((resolve, reject) => window.pendingMedia.push({ media: this, resolve, reject }));
    };
    HTMLMediaElement.prototype.pause = function () {
      window.mediaPauses++;
      nativePause.call(this);
    };
  });
  await page.goto('/');
  const source = page.getByRole('button', { name: '选择原音频播放', exact: true });
  const score = page.getByRole('button', { name: '选择谱曲播放', exact: true });
  const play = page.getByRole('button', { name: '播放', exact: true });
  const pause = page.getByRole('button', { name: '暂停', exact: true });
  const stop = page.getByRole('button', { name: '停止并回到开始', exact: true });
  await expect(source).toBeEnabled();
  await play.click();
  await expect(pause).toBeVisible();
  return { source, score, play, pause, stop };
}

test('the newest audio source wins without a stale start clearing its loading state', async ({ page }) => {
  const { source, score, pause } = await openWithDelayedMedia(page);
  const busy = page.getByRole('button', { name: '正在载入音频', exact: true });
  const status = page.locator('.score-status');

  await source.click();
  await expect.poll(() => page.evaluate(() => window.pendingMedia.length)).toBe(1);
  await expect(busy).toBeVisible();
  await score.click();
  await expect(pause).toBeVisible();
  await expect(score).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toContainText('谱曲播放中');

  await source.click();
  await expect.poll(() => page.evaluate(() => window.pendingMedia.length)).toBe(2);
  const { reused, pauses } = await page.evaluate(async () => {
    const [older, newer] = window.pendingMedia;
    const pauses = window.mediaPauses;
    older.resolve();
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    return { reused: older.media === newer.media, pauses };
  });
  expect(reused).toBe(true);
  await expect(busy).toBeVisible();
  expect(await page.evaluate(() => window.mediaPauses)).toBe(pauses);

  await page.evaluate(() => window.pendingMedia[1].resolve());
  await expect(pause).toBeVisible();
  await expect(status).toContainText('原音频播放中');
});

test('stop cancels an unfinished load immediately and suppresses its late error', async ({ page }) => {
  const { source, score, play, pause, stop } = await openWithDelayedMedia(page);
  await source.click();
  await expect.poll(() => page.evaluate(() => window.pendingMedia.length)).toBe(1);
  await stop.click();
  await expect(play).toBeVisible();
  await expect(page.locator('.position-display strong')).toHaveText('01:01');

  await score.click();
  await play.click();
  await expect(pause).toBeVisible();
  await page.evaluate(async () => {
    window.pendingMedia[0].reject(new Error('过期原音频请求'));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await expect(page.locator('.score-status')).toContainText('谱曲播放中');
  await expect(page.getByText('过期原音频请求')).toHaveCount(0);
});

test('the score starts with the audition mix chosen while the soundfonts load', async ({ page }) => {
  const source = createDemoProject();
  source.source = { kind: 'manual', warnings: [] };
  source.parts = source.parts.slice(0, 2).map((part, index) => ({ ...part, volume: index === 0 ? .7 : .53 }));
  await page.addInitScript((source) => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
    window.mixerTargets = [];
    const setTarget = AudioParam.prototype.setTargetAtTime;
    AudioParam.prototype.setTargetAtTime = function (target, start, constant) {
      if (constant === .015) window.mixerTargets.push(target);
      return setTarget.call(this, target, start, constant);
    };
  }, source);
  let release!: () => void;
  const loading = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/soundfonts/*.json', async (route) => {
    await loading;
    await route.continue();
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '排练室', exact: true }).click();
    await page.getByRole('button', { name: `练习 ${source.parts[0].name}`, exact: true }).click();
    await page.getByRole('button', { name: '播放', exact: true }).click();
    await expect(page.getByRole('button', { name: '正在载入音频', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '单听此部', exact: true }).click();
    await expect(page.getByRole('button', { name: '恢复混音', exact: true })).toBeVisible();
    release();
    await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
    const targets = await page.evaluate(() => window.mixerTargets.slice(-2));
    expect(targets).toEqual([.7, 0]);
  } finally {
    release();
  }
});
