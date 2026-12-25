import { expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { ensembleVP } from '../src/lib/arrangeVocalPercussion';
import type { NoteEvent, ScorePart } from '../src/lib/types';

function alternating(tempo = 104, extra = false) {
  const p = createDemoProject();
  p.measures = 10;
  p.tempo = tempo;
  p.timeSignature = [4, 4];
  p.source = {
    kind: 'audio',
    warnings: [],
    analysis: { transforms: [], quality: { drumProposalVersion: 'drum-stem-attacks-5' } },
  };
  const kit: ScorePart = {
    ...p.parts[0],
    id: 'drums',
    sourceId: 'drums',
    role: 'percussion',
    roleSource: 'model',
    notes: [],
  };
  const low: ScorePart = { ...p.parts[0], id: 'voice-b', role: 'bass', notes: [] };
  p.parts = [kit, low];
  p.arrangement = {
    options: {
      preset: 'solo-satb',
      engine: 'groove',
      style: 'pop',
      difficulty: 'medium',
      vocalWriting: 'ensemble-2',
      vpSourceId: kit.id,
      percussion: true,
      transpose: 0,
    },
    report: { warnings: [], changes: [], ranges: [] },
  };
  for (let i = 0; i < p.measures; i++) {
    const t = i * 4;
    const hits = [
      [0, 36],
      [0.5, 42],
      [1, 38],
      ...(i % 2
        ? [
            [1.5, 36],
            [2, 42],
            [2.5, 42],
            [2.75, 36],
          ]
        : [
            [1.5, 42],
            [2, 36],
            [2.5, 42],
          ]),
      [3, 38],
      [3.5, extra ? 36 : 42],
    ];
    for (const [at, midi] of hits)
      kit.notes.push({
        id: 'hit-' + (at + t),
        start: t + at,
        duration: 0.25,
        origin: 'transcribed',
        midi,
        velocity: midi === 42 ? 0.34 : 0.8,
      });
    low.notes.push({
      id: 'low-' + i,
      start: t + 1.4375,
      duration: 1.125,
      midi: 42,
      velocity: 0.65,
      origin: 'arranged',
    });
  }
  const write = () => ensembleVP(p, p, p.arrangement!.options, false)!.notes;
  return { p, low, kit, write };
}
const bars = (notes: NoteEvent[], i = 3) => notes.filter((n) => Math.floor(n.start / 4) === i);
const kicks = (notes: NoteEvent[]) => notes.filter((n) => n.midi === 36).map((n) => n.start % 4);

it.each([false, true])(
  'lets the bass carry the push and the singer the returning pulse (late kick: %s)',
  (extra) => {
    const { p, write } = alternating(108, extra);
    const original = structuredClone(p.parts);
    const notes = write();
    expect(p.parts).toEqual(original);
    expect(kicks(bars(notes))).toEqual(extra ? [0, 2, 3.5] : [0, 2]);
    expect(bars(notes).find((n) => n.start === 14)).toMatchObject({ origin: 'arranged', midi: 36 });
    expect(bars(notes).find((n) => n.start === 14)?.sourceRef).toBeUndefined();
    expect(
      bars(notes)
        .filter((n) => n.midi === 38)
        .map((n) => n.start),
    ).toEqual([13, 15]);
    for (const [j, n] of notes.entries()) {
      if (j)
        expect(n.start - notes[j - 1].start).toBeGreaterThanOrEqual(
          Math.max(notes[j - 1].duration, (0.165 * p.tempo) / 60) - 1e-6,
        );
      if (n.sourceRef)
        expect(original[0].notes.find((v) => v.id === n.sourceRef)).toMatchObject({
          start: n.start,
          midi: n.midi,
        });
    }
  },
);

it.each([
  'slow',
  'advanced',
  'edited',
  'accent',
  'fill',
  'no simpler beat',
  'no busy return',
  'offset',
  'short',
  'muted',
  'swing',
])('keeps a distinct drum rhythm: %s', (reason) => {
  const { p, kit, low, write } = alternating(reason === 'slow' ? 72 : 112);
  if (reason === 'advanced') p.arrangement!.options.difficulty = 'advanced';
  if (reason === 'edited') bars(kit.notes)[3].origin = 'manual';
  if (reason === 'accent') bars(kit.notes)[6].articulation = 'accent';
  if (reason === 'fill') bars(kit.notes)[5].midi = 38;
  if (reason === 'no simpler beat') kit.notes = kit.notes.filter((n) => n.start % 4 !== 2 || n.midi !== 36);
  if (reason === 'no busy return')
    kit.notes = kit.notes.filter((n) => n.start % 4 !== 2.75 || n.start === 14.75);
  if (reason === 'offset') low.notes[3].start += 0.5;
  if (reason === 'short') low.notes[3].duration = 0.25;
  if (reason === 'muted') low.muted = true;
  if (reason === 'swing') bars(kit.notes)[1].start = 12 + 2 / 3;
  expect(kicks(bars(write()))).toEqual([0, 1.5, 2.75]);
});
