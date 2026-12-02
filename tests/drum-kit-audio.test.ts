import { describe, expect, it } from 'vitest';
import { synthesizeDrumHit } from '../src/lib/drumKitAudio';

const rate = 48000;

function rms(samples: Float32Array, start: number, end: number): number {
  const count = Math.round((end - start) * rate);
  let sum = 0;
  for (let i = Math.round(start * rate); i < Math.round(start * rate) + count; i++) {
    sum += (samples[i] ?? 0) ** 2;
  }
  return Math.sqrt(sum / count);
}

function crossings(samples: Float32Array): number {
  return samples
    .slice(1, 960)
    .reduce((total, value, index) => total + Number(value < 0 !== samples[index] < 0), 0);
}

describe('physical drum-kit voices', () => {
  it('separates membrane, wires, closed/open hats and tambourine on the recognized GM keys', () => {
    const [kick, snare, closed, open, tambourine, tom] = [36, 38, 42, 46, 54, 47].map((key) =>
      synthesizeDrumHit(key, rate),
    );
    for (const hit of [kick, snare, closed, open, tambourine, tom]) {
      expect(rms(hit, 0, 0.018)).toBeGreaterThan(0.06);
      expect(hit.every((value) => Number.isFinite(value) && Math.abs(value) <= 1)).toBe(true);
      expect(Math.abs(hit.at(-1)!)).toBeLessThan(0.002);
    }
    expect(crossings(kick)).toBeLessThan(crossings(snare));
    expect(crossings(tom) * 4).toBeLessThan(crossings(tambourine));
    expect(rms(open, 0.12, 0.2)).toBeGreaterThan(0.01);
    expect(rms(closed, 0.12, 0.2)).toBe(0);
    expect(rms(tambourine, 0.1, 0.18)).toBeGreaterThan(0.01);
    expect(synthesizeDrumHit(54, rate)).toEqual(tambourine);
  });
});
