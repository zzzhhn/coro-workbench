import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { singableGrid, writtenGroove } from '../src/lib/sungGrid';
import { vocalPhrases } from '../src/lib/vocalBreathing';
import type { ScorePart } from '../src/lib/types';

function line(values: number[][]): ScorePart {
  const p = recording(112).parts[2];
  return {
    ...p,
    notes: values.map(([start, duration], i) => ({
      id: 'hit' + i,
      origin: 'arranged',
      start,
      duration,
      midi: 45 + i,
      lyric: 'dum',
      velocity: 0.6,
    })),
  };
}
it('quantizes boundaries together and never merges attacks, steals a breath or snaps triplets', () => {
  const a = line([
    [0, 0.375],
    [0.375, 0.25],
    [0.625, 0.375],
    [1, 0.125],
    [1.125, 0.375],
    [2, 1 / 3],
    [2 + 1 / 3, 2 / 3],
    [3, 0.375],
    [4, 0.25],
    [4.875, 0.125],
    [6, 1],
  ]);
  const b = singableGrid(a, 8, 112);
  expect(b.notes.map((n) => [n.id, n.midi, n.lyric])).toEqual(a.notes.map((n) => [n.id, n.midi, n.lyric]));
  expect(b.notes.slice(5, 7)).toEqual(a.notes.slice(5, 7));
  expect(b.notes.every((n) => n.duration >= 0.25)).toBe(true);
  expect(b.notes[7].duration).toBe(0.25);
  expect(b.notes[9].start).toBe(4.75);
  expect(vocalPhrases(b.notes, 112).some((r) => r.start === 4)).toBe(true);
  expect(singableGrid(b, 8, 112)).toEqual(b);
});
it('protects infeasible runs, explicit notation and edited attacks', () => {
  const a = line([
    [0, 0.125],
    [0.125, 0.125],
    [1, 0.125],
    [1.125, 0.375],
    [2, 0.375],
    [2.375, 0.625],
  ]);
  a.notes[2].tieTo = a.notes[3].id;
  a.notes[4].origin = 'manual';
  expect(singableGrid(a, 6, 110)).toEqual(a);
});
it('preserves lead performance timing while projecting the written attacks', () => {
  const p = recording(110),
    v = line([
      [0, 0.125],
      [0.125, 0.375],
    ]);
  v.role = 'lead';
  for (const n of v.notes) n.origin = 'transcribed';
  p.parts = [v];
  p.arrangement = {
    sungGrid: 'straight-sixteenth',
    options: { style: 'pop', difficulty: 'medium', percussion: false, preset: 'solo-satb', transpose: 0 },
    report: { warnings: [], changes: [], ranges: [] },
  };
  expect(writtenGroove(p).parts[0].notes.map((n) => n.duration)).toEqual([0.25, 0.25]);
  expect(p.parts[0].notes[0].duration).toBe(0.125);
});
