import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { sharePads, singChords } from '../src/lib/sectionChords';
import { relayLead } from '../src/lib/leadRelay';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { recording } from './fixtures/vocalRecording';
import { pedalVoicing } from '../src/lib/recordingRiff';
import type { ScorePart } from '../src/lib/types';

it('seats a sustained seventh below a solo vowel instead of outlining the same octave again at the top', () => {
  const p = createBlankProject();
  const part = (id: string, range: [number, number]): ScorePart => ({
    ...p.parts[0], role: 'harmony', id, shortName: id, range, notes: [],
  });
  // The solo already has D. F, A and C complete Dm7 and fit three singers.
  const line = [{ id: 'word', midi: 62, velocity: 0.7, duration: 1.5, start: 0 }];
  p.parts = [{ ...part('solo', [50, 80]), role: 'lead', notes: structuredClone(line) },
    part('S', [60, 77]), part('A', [55, 69]), part('T', [50, 66])];
  singChords(p, [{ start: 0, end: 2, tones: [2, 5, 9, 0] }]);
  expect(p.parts[0].notes).toEqual(line);
  const sung = p.parts.slice(1).map(v => v.notes[0].midi!);
  expect(new Set(sung.map(m => m % 12))).toEqual(new Set([0, 5, 9]));
  expect(Math.max(...sung) - Math.min(...sung)).toBeLessThanOrEqual(12);
});

it.each([0, 2, 7])(
  'leaves room against a long ninth, then opens back to the recorded chord (+%s)',
  (shift) => {
    const root = 48 + shift;
    const chord = [root, root + 3, root + 7, root + 10];
    const melody = [
      { start: 8, duration: 1.5, midi: root + 14 },
      { start: 10, duration: 2, midi: root + 19 },
    ];
    const heard = Array.from({ length: 8 }, () => [...chord, root + 14]);
    const row = pedalVoicing(root, chord, heard, melody, 8);
    expect(row[0]).toContain(root + 2);
    expect(row[0]).not.toContain(root + 3);
    expect(row[1]).toEqual(chord);
    const brief = [{ ...melody[0], duration: 0.25 }, melody[1]];
    expect(pedalVoicing(root, chord, heard, brief, 8)[0]).toEqual(chord);
    expect(
      pedalVoicing(
        root,
        chord,
        heard.map(() => chord),
        melody,
        8,
      )[0],
    ).toEqual(chord);
  },
);

it('gives the next singer a new register after a short call, even with room for a breath', () => {
  const source = recording(100);
  const advice = recommendDraft(source, source.parts[0], { ...smallChoir, Solo: 2 });
  const p = generateRecommendedVersion(source, advice).project;
  p.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
  const solo = p.parts.find((v) => v.role === 'lead')!;
  p.parts = [solo];
  p.arrangement!.options.vocalWriting = 'ensemble-2';
  const calls = [51, 51, 65, 67, 65].map((midi, i) => ({
    id: 'word-' + i,
    duration: 0.5,
    midi,
    origin: 'transcribed' as const,
    start: i < 2 ? i : i + 1,
    velocity: 0.85,
  }));
  solo.notes = calls;
  relayLead(p);
  expect(p.parts.map((v) => v.notes.map((n) => n.midi))).toEqual([
    [51, 51],
    [65, 67, 65],
  ]);
  expect(p.parts.flatMap((v) => v.notes)).toEqual(calls);
});

it('hands the answer to a resting section partner without doubling, adding attacks or stealing the solo', () => {
  const p = createBlankProject();
  const voice = (id: string, range: [number, number]): ScorePart => ({
    ...p.parts[0],
    id,
    role: 'harmony',
    name: id,
    shortName: id,
    range,
    notes: [],
  });
  const solo: ScorePart = {
    ...voice('Solo', [55, 76]),
    role: 'lead',
    notes: [{ id: 'call', start: 0, duration: 4, midi: 62, velocity: 0.9, origin: 'manual' }],
  };
  p.parts = [
    solo,
    voice('S1', [65, 77]),
    voice('S2', [63, 76]),
    voice('A1', [55, 66]),
    voice('A2', [55, 65]),
    voice('T', [48, 57]),
  ];
  const before = structuredClone(solo);
  const rhythm = [0.5, 1.25, 2.25, 3.5];
  singChords(p, [{ start: 0, end: 4, tones: [7, 0, 4], rhythm }]);
  for (const v of p.parts.slice(1)) expect(v.notes.length, v.id).toBeGreaterThan(0);
  const events = p.parts.slice(1).flatMap((v) => v.notes);
  expect([...new Set(events.map((n) => n.start))].sort()).toEqual(rhythm);
  for (const at of rhythm) {
    const pitches = events.filter((n) => n.start <= at && n.start + n.duration > at).map((n) => n.midi! % 12);
    expect(pitches.sort()).toEqual([0, 4, 7]);
  }
  expect(p.parts[0]).toEqual(before);
});

it('passes a complete bar of a long pad to the resting alto without a new attack or a shadow', () => {
  const p = createBlankProject();
  p.tempo = 96;
  const make = (id: string): ScorePart => ({
    ...p.parts[0],
    id,
    name: id,
    shortName: id,
    role: 'harmony',
    range: [55, 66],
    notes: [],
  });
  const one = make('A1'),
    two = make('A2');
  const reply = (start: number) => ({
    id: 'response-' + start,
    start,
    duration: 1,
    midi: 57,
    velocity: 0.66,
    origin: 'arranged' as const,
    vocalTask: 'recorded-harmony' as const,
  });
  two.notes = [reply(3), reply(28)];
  p.parts = [one, two];
  const slots = Array.from({ length: 6 }, (_, i) => ({
    start: 4 + i * 4,
    end: 8 + i * 4,
    tones: [i % 2 ? 2 : 0],
  }));
  singChords(p, slots);
  const moved = two.notes.filter((n) => !n.vocalTask);
  expect(moved.length).toBeGreaterThan(0);
  expect(two.notes.filter((n) => n.vocalTask)).toEqual([reply(3), reply(28)]);
  expect([...one.notes, ...moved].map((n) => n.start).sort((a, b) => a - b)).toEqual(
    slots.map((n) => n.start),
  );
  expect(moved.every((n) => n.duration >= 3 && n.start >= 8 && n.start <= 20)).toBe(true);
});

it('can trade a whole offbeat pad between two independent answers', () => {
  const p = createBlankProject();
  p.tempo = 72;
  const make = (id: string): ScorePart => ({
    ...p.parts[0],
    id,
    name: id,
    shortName: id,
    role: 'harmony',
    range: [55, 68],
    notes: [],
  });
  const one = make('A1'),
    two = make('A2');
  const reply = (start: number) => ({
    id: 'reply-' + start,
    start,
    duration: 1,
    midi: 57,
    velocity: 0.6,
    origin: 'arranged' as const,
    vocalTask: 'recorded-harmony' as const,
  });
  two.notes = [reply(1), reply(18)];
  p.parts = [one, two];
  singChords(p, [{ start: 6, end: 12, tones: [0] }]);
  expect(two.notes.map((n) => n.start)).toEqual([1, 6, 18]);
  expect(one.notes.length).toBe(0);
});

it('shares a long opening before the second desk’s first reply, even after cutting the middle', () => {
  const p = createBlankProject();
  p.tempo = 72;
  const make = (id: string): ScorePart => ({
    ...p.parts[0],
    id,
    name: id,
    shortName: id,
    role: 'harmony',
    range: [55, 68],
    notes: [],
  });
  const one = make('S1'),
    two = make('S2');
  const reply = {
    id: 'answer',
    start: 56,
    duration: 1,
    midi: 60,
    velocity: 0.6,
    origin: 'arranged' as const,
    vocalTask: 'recorded-harmony' as const,
  };
  two.notes = [reply];
  p.parts = [one, two];
  const pads = new Set<string>();
  singChords(
    p,
    Array.from({ length: 14 }, (_, i) => ({ start: i * 4, end: i * 4 + 4, tones: [i % 2 ? 4 : 0] })),
    pads,
  );
  expect(two.notes).toEqual([reply]);
  one.notes = one.notes.filter((n) => n.start < 16 || n.start >= 32);
  for (const n of [...one.notes, ...two.notes]) if (n.start >= 32) n.start -= 16;
  const ids = one.notes.map((n) => n.id).sort();
  sharePads(p, pads);
  expect(two.notes.at(-1)).toEqual({ ...reply, start: 40 });
  expect([...one.notes, ...two.notes.slice(0, -1)].map((n) => n.id).sort()).toEqual(ids);
  for (const v of p.parts) {
    const gaps = v.notes.map((n, i) =>
      i ? n.start - (v.notes[i - 1].start + v.notes[i - 1].duration) : n.start,
    );
    expect(Math.max(...gaps)).toBeLessThanOrEqual(12);
  }
});

it('finds air in a written pad without shortening the answer that follows it', () => {
  const p = createBlankProject();
  p.tempo = 60;
  const response = {
    id: 'response',
    start: 6,
    duration: 4,
    midi: 62,
    origin: 'arranged' as const,
    velocity: 0.75,
    vocalTask: 'recorded-harmony' as const,
    sourceRef: 'on-tape',
  };
  const v: ScorePart = {
    ...p.parts[0],
    id: 'S',
    shortName: 'S',
    role: 'harmony',
    range: [60, 72],
    notes: [{ ...response }],
  };
  p.parts = [v];
  singChords(p, [
    { start: 0, end: 6, tones: [0] },
    { start: 10, end: 14, tones: [4] },
  ]);
  expect(v.notes.find((n) => n.id === response.id)).toEqual(response);
  expect(v.notes[0].duration).toBeLessThan(6);
});
