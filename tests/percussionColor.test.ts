import { describe, expect, it } from 'vitest';
import { mouthColor, MOUTH_RATE } from '../src/lib/vocalPercussionAudio';

describe('independent mouth percussion cues', () => {
  it('only changes explicitly requested pop gestures', () => {
    expect(mouthColor(36, 'B', .25)).toBeUndefined();
    expect(mouthColor(38, 'p', .25)).toBeUndefined();
    for (const [midi, text] of [[37, 'k'], [46, 'ch'], [42, 'tsi'], [38, 'ka'], [46, ''], [37, 'kato']] as const) {
      expect(mouthColor(midi, text, .26)).toBeUndefined();
    }
    expect(mouthColor(46, undefined, .3)).toBeUndefined();
    expect(mouthColor(46, 'TSI', 0)).toBeUndefined();
  });

  it('fits each attack in its gate with headroom, quiet edges and repeatable samples', () => {
    for (const [midi, text] of [[36, 'p'], [37, 'ka'], [46, 'tsi']] as const) {
      const x = mouthColor(midi, text, .07)!;
      expect(x.length).toBeLessThanOrEqual(.07 * MOUTH_RATE);
      expect(x[0]).toBeCloseTo(0, 6);
      expect(x.at(-1)).toBeCloseTo(0, 6);
      const peak = Math.max(...x.map(Math.abs));
      expect(peak).toBeGreaterThan(.18);
      expect(peak).toBeLessThan(.95);
      expect(mouthColor(midi, ' ' + text.toUpperCase(), .07)).toEqual(x);
    }
  });

  it('keeps the hiss brighter and longer than the tongue click', () => {
    const tongue = mouthColor(37, 'ka', .4)!;
    const brush = mouthColor(46, 'tsi', .4)!;
    const treble = (x: Float32Array) => x.reduce((e, v, i) => e + (v - (x[i - 1] ?? 0)) ** 2, 0)
      / x.reduce((e, v) => e + v ** 2, 0);
    expect(treble(brush)).toBeGreaterThan(treble(tongue) * 1.6);
    expect(brush.length).toBeGreaterThan(tongue.length * 1.5);
  });
});
