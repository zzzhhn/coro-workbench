import { test, expect } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';

test('the onset A/B shares a clock and keeps the surrounding Solo notes', async ({ page }) => {
  const source = createBlankProject();
  source.source.kind = 'audio';
  source.tempo = 120;
  source.parts[0].id = 'game-vocals';
  source.parts[0].role = 'lead';
  source.parts[0].program = 53;
  source.parts[0].instrument = 'GAME Medium';
  source.parts[0].notes = [60, 64, 65].map((midi, i) => ({
    id: `note-${i}`, midi, start: 3 + i, duration: 1, velocity: .8, origin: 'transcribed',
  }));
  source.source.analysis = {
    transforms: [],
    leadOnsetPreview: {
      version: 'lead-onset-preview-1', partId: 'game-vocals',
      gestures: [{ noteId: 'note-1', targetMidi:64, startBeat: 4, durationBeats: 1, direction: 'up',
        points: [{ seconds: 0, cents: -110 }, { seconds: .055, cents: -70 }, { seconds: .12, cents: 0 }] }],
    },
  };

  await page.addInitScript(saved => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source: saved, active: 'source', savedAt: saved.updatedAt }));
    const starts: Array<{ at: number; rate: number; samples: Float32Array }> = [];
    (window as unknown as { onsetStarts: typeof starts }).onsetStarts = starts;
    const native = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at = 0, offset?: number, duration?: number) {
      if (this.context instanceof AudioContext && this.buffer) {
        starts.push({ at, rate: this.buffer.sampleRate, samples: this.buffer.getChannelData(0) });
      }
      native.call(this, at, offset, duration);
    };
  }, source);
  await page.goto('/');
  await page.getByRole('button', { name: '试听起音滑音' }).click();
  const dialog = page.getByRole('dialog', { name: '起音滑音试听' });
  await expect(dialog.getByRole('button', { name: '听原始人声分轨' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '播放合成试听' }).click();
  await expect(dialog.getByRole('button', { name: '停止合成试听' })).toBeVisible();
  await dialog.getByRole('button', { name: 'B · 测得的滑音' }).click();
  await expect(dialog.getByRole('button', { name: 'B · 测得的滑音' })).toHaveAttribute('aria-pressed', 'true');

  const result = await page.evaluate(() => {
    const events = (window as unknown as { onsetStarts: Array<{ at: number; rate: number; samples: Float32Array }> }).onsetStarts;
    const [a, b] = events;
    function diff(from: number, to: number) {
      let maximum = 0;
      for (let i = Math.floor(from * a.rate); i < Math.floor(to * a.rate); i++) {
        maximum = Math.max(maximum, Math.abs(a.samples[i] - b.samples[i]));
      }
      return maximum;
    }
    return {
      plays: events.length,
      sharedClock: a.at === b.at && a.rate === b.rate && a.samples.length === b.samples.length,
      precedingNote: diff(.56, .9),
      measuredOnset: diff(1.02, 1.14),
      followingNote: diff(1.65, 1.9),
    };
  });
  expect(result.plays).toBe(2);
  expect(result.sharedClock).toBe(true);
  expect(result.precedingNote).toBe(0);
  expect(result.measuredOnset).toBeGreaterThan(.001);
  expect(result.followingNote).toBe(0);
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeDisabled();
});
