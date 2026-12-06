import { expect, test, type Page } from '@playwright/test';
import { encodeWav } from '../../src/lib/audio';
import { createDemoProject } from '../../src/lib/demo';
import { openDemoWorkspace } from './workspace-helpers';

type PendingMedia = { media: HTMLMediaElement; resolve: () => void; reject: (error: Error) => void };
declare global {
  interface Window {
    pendingMedia: PendingMedia[];
    mediaPauses: number;
    mixerChannels: GainNode[];
    sourceStarts: { file: string; seconds: number }[];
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
  await openDemoWorkspace(page);
  const compare = page.getByRole('button', { name: '原声对照', exact: true });
  const choose = async (track: '谱面' | '原录音') => {
    await compare.click();
    const dialog = page.getByRole('dialog', { name: '原声对照' });
    const radio = dialog.getByRole('radio', { name: track === '谱面' ? /^谱面$/ : /^原录音/ });
    await radio.check();
    await expect(radio).toBeChecked();
    await dialog.getByRole('button', { name: '关闭对话框' }).click();
  };
  const play = page.getByRole('button', { name: '播放', exact: true });
  const pause = page.getByRole('button', { name: '暂停', exact: true });
  const stop = page.getByRole('button', { name: '停止并回到开始', exact: true });
  await expect(compare).toBeEnabled();
  await play.click();
  await expect(pause).toBeVisible();
  return { choose, compare, play, pause, stop };
}

test('the newest audio source wins without a stale start clearing its loading state', async ({ page }) => {
  const { choose, compare, pause } = await openWithDelayedMedia(page);
  const busy = page.getByRole('button', { name: '正在载入音频', exact: true });

  await choose('原录音');
  await expect.poll(() => page.evaluate(() => window.pendingMedia.length)).toBe(1);
  await expect(busy).toBeVisible();
  await choose('谱面');
  await expect(pause).toBeVisible();
  await expect(compare).toHaveText('原声对照');

  await choose('原录音');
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
  await expect(compare).toHaveText('原录音');
});

test('stop cancels an unfinished load immediately and suppresses its late error', async ({ page }) => {
  const { choose, compare, play, pause, stop } = await openWithDelayedMedia(page);
  await choose('原录音');
  await expect.poll(() => page.evaluate(() => window.pendingMedia.length)).toBe(1);
  await stop.click();
  await expect(play).toBeVisible();
  await expect(page.locator('.position-display strong')).toHaveText('01:01');

  await choose('谱面');
  await play.click();
  await expect(pause).toBeVisible();
  await page.evaluate(async () => {
    window.pendingMedia[0].reject(new Error('过期原音频请求'));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await expect(compare).toHaveText('原声对照');
  await expect(page.getByText('过期原音频请求')).toHaveCount(0);
});

test('original recording and stem switch at the current score position, and rehearsal opens on the score', async ({ page }) => {
  const score = createDemoProject();
  score.source = { kind: 'audio', warnings: [] };
  const root = '/api/audio/' + 'b'.repeat(32) + '/';
  score.originalAudio = { name: '对照录音.wav', url: root + 'source.wav', duration: 45, offsetSeconds: 0, tempo: score.tempo };
  score.parts[0].stemUrl = root + 'stem-vocals.wav';
  score.parts[1].stemUrl = score.parts[0].stemUrl;
  const samples = new Float32Array(45 * 8000);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin(2 * Math.PI * 220 * i / 8000);
  const wave = Buffer.from(encodeWav({ sampleRate: 8000, length: samples.length, numberOfChannels: 1, getChannelData: () => samples } as AudioBuffer));
  await page.route(url => url.pathname.startsWith(root), route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    if (!range) return route.fulfill({ contentType: 'audio/wav', body: wave });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), wave.length - 1) : wave.length - 1;
    return route.fulfill({ status: 206, contentType: 'audio/wav', body: wave.subarray(start, end + 1),
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${wave.length}` } });
  });
  await page.addInitScript(source => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
    window.sourceStarts = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.addEventListener('playing', () => window.sourceStarts.push({ file: this.currentSrc, seconds: this.currentTime }), { once: true });
      return play.call(this);
    };
  }, score);
  await page.goto('/');
  const jump = page.getByLabel('跳转小节');
  await jump.fill('5');
  await jump.press('Enter');
  const compare = page.getByRole('button', { name: '原声对照', exact: true });
  await compare.click();
  const dialog = page.getByRole('dialog', { name: '原声对照' });
  await dialog.getByRole('radio', { name: /^原录音/ }).check();
  await dialog.getByRole('button', { name: '从当前位置播放' }).click();
  await expect.poll(() => page.evaluate(() => window.sourceStarts.at(-1)?.file)).toContain('source.wav');
  const stemName = score.parts.slice(0, 2).map(part => part.name).join('、');
  await dialog.getByRole('radio', { name: stemName + '分轨', exact: true }).check();
  await expect.poll(() => page.evaluate(() => window.sourceStarts.at(-1)?.file)).toContain('stem-vocals.wav');
  await dialog.getByRole('button', { name: '暂停', exact: true }).click();
  const starts = await page.evaluate(() => window.sourceStarts);
  expect(Math.abs(starts[0].seconds - 16 * 60 / score.tempo)).toBeLessThan(1);
  expect(Math.abs(starts[1].seconds - starts[0].seconds)).toBeLessThan(2);
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await expect(compare).toHaveText(stemName);
  await expect(page.locator('.position-display strong')).toHaveText(/^05:/);
  await page.getByRole('button', { name: '排练室', exact: true }).click();
  await expect(compare).toHaveCount(0);
  await page.getByRole('button', { name: '返回编辑', exact: true }).click();
  await expect(compare).toHaveText('原声对照');
  await expect(jump).toHaveValue('5');
});

test('the score starts with the audition mix chosen while the soundfonts load', async ({ page }) => {
  const source = createDemoProject();
  source.source = { kind: 'manual', warnings: [] };
  source.parts = source.parts.slice(0, 2).map((part, index) => ({ ...part, volume: index === 0 ? .7 : .53 }));
  await page.addInitScript((source) => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
    window.mixerChannels = [];
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode, ...args: number[]) {
      if (this instanceof GainNode && target instanceof StereoPannerNode) window.mixerChannels.push(this);
      return Reflect.apply(connect, this, [target, ...args]);
    } as typeof connect;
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
    await expect.poll(() => page.evaluate(() =>
      window.mixerChannels.slice(-2).map(channel => Number(channel.gain.value.toFixed(3))),
    )).toEqual([.7, 0]);
  } finally {
    release();
  }
});
