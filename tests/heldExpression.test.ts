import { expect, it } from 'vitest';
import { closingRelease, heldExpression, symbolPerformance } from '../src/lib/symbolPerformance';
import { recording } from './fixtures/vocalRecording';

const clock = { seconds: (beat: number) => beat * 0.5 };
const v = recording().parts[0];
const pad = { ...v.notes[0], duration: 8 };
const line = { ...v, symbols: [{ staff: 1, tool: 'diminuendo', beat: 2, endBeat: 6 }] };
const sample = (skip: number, seconds: number) => heldExpression(line, pad, clock, skip, seconds);

it('carries a hairpin through an existing vowel, with no jump at a resume or loop cut', () => {
  expect(sample(0, 4)).toEqual([
    { time: 0, factor: 1 },
    { time: 1, factor: 1 },
    { time: 3, factor: 0.65 },
  ]);
  expect(sample(2, 0.5)).toEqual([
    { time: 0, factor: 0.825 },
    { time: 0.5, factor: 0.7375 },
  ]);
  expect(sample(3.1, 0.5)).toEqual([{ time: 0, factor: 0.65 }]);
  expect(sample(0, 1)).toEqual([]);
  expect(heldExpression(line, { ...pad, staff: 2 }, clock, 0, 4)).toEqual([]);
});
it('does not apply the attack dynamics twice on a syllable inside the hairpin', () => {
  const [n] = symbolPerformance(line, [{ ...pad, start: 4, duration: 4 }]);
  const curve = heldExpression(line, n, clock, 0, 2);
  expect(curve[0]).toEqual({ time: 0, factor: 1 });
  expect(n.velocity * curve[1].factor).toBeCloseTo(pad.velocity * 0.65);
});
it('holds between consecutive gestures and uses the performed length', () => {
  const part = { ...line, symbols: [...line.symbols, { staff: 1, tool: 'crescendo', beat: 7, endBeat: 8 }] };
  const curve = heldExpression(part, pad, { seconds: (x) => x }, 0, 8);
  expect(curve.slice(-2)).toEqual([
    { time: 7, factor: 0.65 },
    { time: 8, factor: 0.65 * 1.35 },
  ]);
});

it('finishes a final diminuendo together even on a carried note, without affecting a loop cut or staccato', () => {
  const p = { ...line, notes: [pad], symbols: [{ staff: 1, tool: 'diminuendo', beat: 4, endBeat: 8 }] };
  expect(closingRelease(p, pad, clock, 0, 4)).toBe(0.25);
  expect(closingRelease(p, { ...pad, start: 6, duration: 2 }, clock, 0, 1)).toBe(0.25);
  expect(closingRelease(p, pad, clock, 3, 0.85)).toBe(0);
  expect(closingRelease(p, { ...pad, articulation: 'staccato' }, clock, 0, 4)).toBe(0);
  expect(closingRelease({ ...p, notes: [...p.notes, { ...pad, start: 9 }] }, pad, clock, 0, 4)).toBe(0);
});
