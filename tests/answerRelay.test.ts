import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { relayAnswerTail } from '../src/lib/answerRelay';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const note = (id: string, start: number, duration: number, midi: number): NoteEvent => ({
  id,
  start,
  duration,
  midi,
  velocity: 0.6,
  origin: 'transcribed',
});

function excerpt() {
  const source = recording(120),
    [lead, guide] = source.parts;
  lead.notes = [note('call', 11.75, 1.25, 69), note('x', 13, 0.5, 72), note('y', 13.5, 1, 68)];
  guide.notes = [
    note('old', 4, 1, 69),
    note('a', 5, 0.5, 72),
    note('b', 5.5, 1, 68),
    note('counter', 12, 1, 64),
    note('c', 13, 0.5, 60),
    note('d', 13.5, 1, 68),
  ];
  source.source.analysis!.independentVocals!.phrases = [
    {
      branch: 'backing',
      kind: 'duet',
      anchors: [{ ...lead.notes[0] }],
      backingAnchors: [{ ...guide.notes[3] }],
      notes: [
        {
          id: 'counter',
          midi: 64,
          start: 12,
          duration: 1,
          sourceStartMs: 6000,
          sourceEndMs: 6500,
          supportFrames: 20,
          pairedFrames: 16,
        },
      ],
    },
  ];
  const desk = guide.notes
    .slice(0, 3)
    .map((n): NoteEvent => ({
      ...n,
      id: 'response-' + n.id,
      sourceRef: n.id,
      origin: 'arranged',
      vocalTask: 'recorded-harmony',
    }));
  const p: ScoreProject = {
    ...source,
    source: { kind: 'audio', warnings: [] },
    parts: [
      { ...lead, id: 'solo', notes: structuredClone(lead.notes) },
      { ...guide, id: 'upper', range: [60, 76], notes: desk },
    ],
    arrangement: {
      options: {
        style: 'pop',
        difficulty: 'medium',
        percussion: false,
        preset: 'solo-satb',
        transpose: 0,
        leadPartId: lead.id,
        vocalWriting: 'ensemble-2',
        ensemble: { Solo: 1, S: 2, A: 1, T: 1, B: 1, VP: 0 },
      },
      report: { warnings: [], changes: [], ranges: [] },
    },
  };
  p.parts[0].notes[1].lyric = 'ah';
  return { source, p };
}
it('passes only the observed tail, preserving its octave, attack, duration and lyrics', () => {
  const { source, p } = excerpt();
  const original = structuredClone(source);
  const [call, ...tail] = p.parts[0].notes;
  expect(relayAnswerTail(source, p)).toBe(1);
  expect(p.parts[0].notes).toEqual([call]);
  expect(p.parts[1].notes.slice(-2)).toEqual(
    tail.map((n, i) => ({ ...n, vocalTask: 'lead-response', sourceRef: i ? 'd' : 'c' })),
  );
  expect(relayAnswerTail(source, p)).toBe(0);
  expect(source).toEqual(original);
});
it('needs independent entry, fresh matching attacks, a free singer and no protected material', () => {
  for (const edit of [
    ({ source }: ReturnType<typeof excerpt>) => source.parts[1].notes.pop(),
    ({ source }: ReturnType<typeof excerpt>) => (source.parts[1].notes[4].midi = 63),
    ({ source }: ReturnType<typeof excerpt>) => (source.parts[1].notes[3].start += 0.25),
    ({ p }: ReturnType<typeof excerpt>) => p.parts[1].notes.push(note('keep', 13, 0.5, 65)),
    ({ p }: ReturnType<typeof excerpt>) => (p.parts[0].notes[1].origin = 'manual' as const),
    ({ p }: ReturnType<typeof excerpt>) => (p.parts[1].range = [62, 71] as [number, number]),
  ]) {
    const pair = excerpt();
    edit(pair);
    const before = structuredClone(pair.p);
    expect(relayAnswerTail(pair.source, pair.p)).toBe(0);
    expect(pair.p).toEqual(before);
  }
  const { source, p } = excerpt();
  expect(relayAnswerTail(source, p, [{ start: 12, end: 16 }])).toBe(0);
});
