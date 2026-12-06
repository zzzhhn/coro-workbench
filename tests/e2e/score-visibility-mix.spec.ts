import { expect, test } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';

declare global {
  interface Window {
    outputMeters: AnalyserNode[];
  }
}

test('a resting part can disappear per line without moving chord or note ownership', async ({ page }) => {
  const source = createBlankProject();
  const part = source.parts[0];
  source.parts = ['Upper', 'Lower'].map((name, index) => ({
    ...part, name, id: name, shortName: name, program: 73, instrument: 'flute',
    notes: [{ id: name, start: index ? 0 : 16, duration: 2, midi: 69, velocity: .7 }],
  }));
  source.chords = [{ start: 0, duration: 4, symbol: 'F', pitches: [65, 69, 72] }];
  await page.addInitScript(source => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
  }, source);
  await page.goto('/');
  await page.getByRole('combobox', { name: '每段显示小节' }).selectOption('all');
  const toggle = page.getByRole('button', { name: '隐藏休止声部' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const first = page.locator('.notation svg[data-first-measure="1"]');
  await expect(first.locator('g.abcjs-staff')).toHaveCount(2);
  await toggle.click();
  await expect(first.locator('g.abcjs-staff')).toHaveCount(1);
  await expect(first.getByTestId('score-chord')).toHaveAttribute('data-chord-beat', '0');
  await expect(first.locator('.abcjs-note[data-part-id="Lower"]')).toHaveCount(1);
  await expect(page.locator('.abcjs-note[data-part-id="Upper"]')).toHaveCount(1);
  await toggle.click();
  await expect(first.locator('g.abcjs-staff')).toHaveCount(2);
});

test('live faders change the stereo mix while held, on release and after replay', async ({ page }) => {
  const source = createBlankProject();
  // Identical sustained samples on opposite sides isolate the two faders.
  // Compare real PCM after compression and monitor gain, not the slider DOM.
  source.parts = [-1, 1].map((pan, i) => ({
    ...source.parts[0], id: 'voice' + i, name: 'Voice ' + i, pan, volume: 1,
    instrument: 'choir_aahs', program: 52,
    notes: [{ id: 'held' + i, midi: 60, start: 0, duration: 20, velocity: .7 }],
  }));
  await page.addInitScript(source => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode, ...args: number[]) {
      if (this instanceof AnalyserNode && target instanceof AudioDestinationNode) {
        const split = this.context.createChannelSplitter(2);
        this.connect(split);
        window.outputMeters = [0, 1].map(side => {
          const meter = this.context.createAnalyser();
          meter.fftSize = 1024;
          split.connect(meter, side);
          return meter;
        });
      }
      return Reflect.apply(connect, this, [target, ...args]);
    } as typeof connect;
  }, source);
  await page.goto('/');
  const open = page.getByRole('button', { name: '显示声部面板' });
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  if (await open.isVisible()) await open.click();
  const slider = page.getByRole('slider', { name: 'Voice 0 音量' });
  await slider.scrollIntoViewIfNeeded();
  const play = page.getByRole('button', { name: '播放', exact: true });
  const ratio = () => page.evaluate(() => {
    if (!window.outputMeters) return -1;
    const [left, right] = window.outputMeters.map(meter => {
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return Math.max(...samples.map(Math.abs));
    });
    return right > .0001 ? left / right : -1;
  });
  await play.click();
  await expect.poll(ratio).toBeCloseTo(1, 2);
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 5, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 1, y, { steps: 5 });
  await expect.poll(ratio).toBeCloseTo(0, 3);
  await page.mouse.move(box.x + box.width / 2, y);
  await expect.poll(ratio).toBeCloseTo(.5, 1);
  await page.mouse.up();
  await page.getByRole('button', { name: '停止并回到开始' }).click();
  await play.click();
  await expect.poll(ratio).toBeCloseTo(.5, 1);
  await slider.press('End');
  await expect.poll(ratio).toBeCloseTo(1, 2);
});
