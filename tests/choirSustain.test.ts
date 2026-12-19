import { describe, expect, it } from 'vitest';
import { prepareChoirLoop } from '../src/lib/choirSustain';

function sample(hz: number, seconds: number) {
  const length = Math.round(hz * seconds);
  const channels = [0.22, 0.9].map((phase) =>
    Float32Array.from(
      { length },
      (_, i) =>
        0.43 * Math.sin((2 * Math.PI * 232.7 * i) / hz + phase) +
        0.18 * Math.cos((2 * Math.PI * 465.4 * i) / hz + phase),
    ),
  );
  const buffer = {
    length,
    sampleRate: hz,
    numberOfChannels: 2,
    getChannelData: (channel: number) => channels[channel],
  } as AudioBuffer;
  return { channels, buffer };
}
describe('choir sustain', () => {
  it.each([22050, 44100, 48000])(
    'wraps into consecutive frames in both channels at %d Hz without changing the attack',
    (hz) => {
      const { buffer, channels } = sample(hz, 1.57),
        original = channels.map((c) => c.slice());
      const loop = prepareChoirLoop(buffer)!;
      const left = Math.round(loop.start * hz),
        right = Math.round(loop.end * hz);
      expect(Math.abs(loop.end - 1.57 * 0.7)).toBeLessThan(0.0121);
      expect(loop.end - loop.start).toBeGreaterThan(0.5);
      for (const [i, s] of channels.entries()) {
        expect(s[right - 1]).toBe(original[i][left - 1]);
        expect(s[left]).toBe(original[i][left]);
        expect(s.slice(0, Math.floor(hz)).every((x, k) => x === original[i][k])).toBe(true);
        const fade = Math.round(hz * 0.04);
        const rms = (data: Float32Array) => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
        expect(rms(s.slice(right - fade, right))).toBeGreaterThan(
          0.9 * rms(original[i].slice(right - fade, right)),
        );
      }
    },
  );
  it('leaves a short sample unlooped and unedited', () => {
    const { buffer, channels } = sample(44100, 0.8);
    const data = channels[0].slice();
    expect(prepareChoirLoop(buffer)).toBeUndefined();
    expect(channels[0].every((n, k) => n === data[k])).toBe(true);
  });
});
