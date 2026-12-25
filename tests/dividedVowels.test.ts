import { expect, it } from 'vitest';
import { inspectArrangement } from '../src/lib/arrange';
import { voiceDividedVowels } from '../src/lib/recordingParts';
import type { NoteEvent } from '../src/lib/types';
import { recording } from './fixtures/vocalRecording';

function chord(entrance: number, duration: number, tempo = 76) {
  const p = recording(tempo);
  const n: NoteEvent = {
    id: 'groove-a-1',
    start: 0,
    duration: 8,
    midi: 65,
    velocity: 0.55,
    lyric: 'oo',
    origin: 'arranged',
  };
  // An upper reply comes below the alto's available chord tones. The alto
  // can breathe but the recorded answer must not move or be sliced in two.
  const reply: NoteEvent = {
    id: 'answer',
    start: entrance,
    duration,
    midi: 60,
    velocity: 0.72,
    origin: 'arranged',
    vocalTask: 'recorded-harmony',
    sourceRef: 'measured-123',
  };
  p.chords = [{ start: 0, duration: 8, symbol: 'F', pitches: [53, 57, 60] }];
  p.arrangement = {
    options: {
      preset: 'solo-satb',
      style: 'pop',
      engine: 'groove',
      recordingFeel: 'strummed',
      divisi: ['S'],
      vocalWriting: 'ensemble-2',
      difficulty: 'medium',
      percussion: false,
      transpose: 0,
    },
    report: { warnings: [], ranges: [], changes: [] },
  };
  p.parts = [
    { ...p.parts[1], id: 'voice-s2', shortName: 'S2', role: 'harmony', range: [60, 76], notes: [reply] },
    { ...p.parts[1], id: 'voice-a', shortName: 'A1', role: 'harmony', range: [62, 67], notes: [n] },
  ];
  return p;
}

it.each([68, 92])('lets a pad resume after a lower answer inside the long vowel at %i bpm', (tempo) => {
  const p = chord(3.5, 0.75, tempo);
  const before = structuredClone(p.parts[0]);
  expect(inspectArrangement(p).warnings.some((w) => w.includes('交叉'))).toBe(true);
  voiceDividedVowels(p);
  expect(p.parts[0]).toEqual(before);
  const line = p.parts[1].notes;
  expect(line.map((n) => [n.start, n.duration, n.midi])).toEqual([
    [0, 3.5, 65],
    [4.25, 3.75, 65],
  ]);
  expect(new Set(line.map((n) => n.id)).size).toBe(2);
  expect(line.every((n) => !n.sourceRef && n.origin === 'arranged')).toBe(true);
  expect(inspectArrangement(p).warnings).toEqual([]);
});

it('keeps the chord between separate answers and honours a protected passage', () => {
  const p = chord(1.5, 0.5);
  p.parts[0].notes.push({ ...p.parts[0].notes[0], id: 'again', start: 6 });
  const original = structuredClone(p.parts);
  voiceDividedVowels(p, [{ start: 4, end: 5 }]);
  expect(p.parts).toEqual(original);
  voiceDividedVowels(p);
  const line = p.parts[1].notes;
  expect(line.map((n) => [n.start, n.duration])).toEqual([
    [0, 1.5],
    [2, 4],
    [6.5, 1.5],
  ]);
  expect(new Set(line.map((n) => n.id)).size).toBe(3);
});

it('keeps both returns identifiable if a second answer enters before the first', () => {
  const p = chord(5, 1);
  voiceDividedVowels(p);
  const later = structuredClone(p.parts[1].notes.at(-1));
  p.parts[0].notes.unshift({ ...p.parts[0].notes[0], id: 'earlier', start: 1 });
  voiceDividedVowels(p);
  const notes = p.parts[1].notes;
  expect(notes.map((n) => [n.start, n.duration])).toEqual([
    [0, 1],
    [2, 3],
    [6, 2],
  ]);
  expect(notes.at(-1)).toEqual(later);
  expect(new Set(notes.map((n) => n.id)).size).toBe(3);
  const double = structuredClone(p.parts);
  voiceDividedVowels(p);
  expect(p.parts).toEqual(double);
});

it.each([true, false])('only lets a tiny breath resumption give way, never a new attack: %s', (split) => {
  const p = chord(3.5, 0.5);
  const alto = p.parts[1],
    first = alto.notes[0];
  first.duration = 3;
  const last = { ...first, start: 4, duration: 2, id: 'groove-a-3', midi: 62 };
  const tail = {
    ...first,
    start: 3.625,
    duration: 0.375,
    id: split ? 'groove-a-breath-2' : 'groove-a-2',
    lyric: undefined,
  };
  alto.notes = [first, tail, last];
  voiceDividedVowels(p);
  expect(alto.notes.some((n) => n.id === tail.id)).toBe(!split);
  expect(alto.notes.some((n) => n.id === last.id && n.start === 4)).toBe(true);
});

it.each(['manual', 'word', 'tie', 'lock', 'guide', 'accent', 'original'])(
  'does not rewrite a protected vowel: %s',
  (reason) => {
    const p = chord(2, 1);
    const n = p.parts[1].notes[0];
    if (reason === 'manual') n.origin = 'manual';
    if (reason === 'word') n.lyric = 'text';
    if (reason === 'tie') n.tieTo = 'next';
    if (reason === 'lock') p.arrangement!.locks = [{ first: 1, last: 2 }];
    if (reason === 'guide') n.sourceRef = 'source-alto';
    if (reason === 'accent') n.articulation = 'accent';
    if (reason === 'original') delete p.arrangement!.options.recordingFeel;
    const before = structuredClone(p.parts);
    voiceDividedVowels(p);
    expect(p.parts).toEqual(before);
  },
);
