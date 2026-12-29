import { expect, it } from 'vitest';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { type Colour } from '../src/lib/recordingColours';
import { riffArticulation } from '../src/lib/recordingRiff';
import { seatSectionReplies } from '../src/lib/sectionReplies';
import { singChords } from '../src/lib/sectionChords';
import type { NoteEvent } from '../src/lib/types';
import { recording } from './fixtures/vocalRecording';

const note = (start: number, midi: number, duration: number, velocity = 0.8) => ({
  id: 'p' + start,
  midi,
  start,
  duration,
  velocity,
  origin: 'transcribed' as const,
});
const bar: Colour = {
  start: 0,
  pitches: [],
  chords: [
    { start: 0, duration: 2, pitches: [48, 52, 55], symbol: 'C' },
    { start: 2, duration: 2, pitches: [53, 57, 60], symbol: 'F' },
  ],
  bass: [note(0, 36, 1.2), note(1, 43, 0.5), note(2, 41, 1), note(3.27, 45, 0.72)],
};
const anchors = [note(0, 48, 2), note(2, 41, 2)];
const sing = (melody: typeof anchors = [], a = bar, range: [number, number] = [36, 51]) =>
  riffArticulation(a, 2, 5, anchors, 0, range, melody);
it('lets a recurring bass vary with the plucks in this bar without inventing new harmonic changes', () => {
  expect(sing().map((n) => [n.start, n.duration, n.midi])).toEqual([
    [0, 1, 48],
    [1, 0.5, 43],
    [2, 1.25, 41],
    [3.25, 0.75, 45],
  ]);
  expect(anchors.map((n) => n.duration)).toEqual([2, 2]);
  const thin = sing([], {
    ...bar,
    bass: [bar.bass[0], note(1, 43, 0.12), bar.bass[2], note(3, 45, 0.45, 0.3)],
  });
  expect(thin.map((n) => n.start)).toEqual([0, 2]);
  expect(thin[0].duration).toBe(1);
});
it('keeps space for dense lead attacks and respects the actual lower voice', () => {
  expect(sing([note(1, 70, 0.5), note(1.25, 71, 0.25), note(3.25, 68, 0.25)]).map((n) => n.start)).toEqual([
    0, 2,
  ]);
  expect(sing([], bar, [46, 52]).map((n) => n.start)).toEqual([0, 2]);
});

const answer = (start: number) => [note(start, 67, 1), note(start + 1, 69, 0.5), note(start + 1.5, 65, 1)];
function example() {
  const s = recording(100);
  const p = generateRecommendedVersion(s, recommendDraft(s, s.parts[0])).project;
  const opts = p.arrangement!.options;
  opts.ensemble = { Solo: 1, S: 2, A: 1, T: 1, B: 1, VP: 1 };
  opts.vocalWriting = 'ensemble-2';
  opts.leadPartId = 'tune';
  opts.difficulty = 'medium';
  const line = s.parts[1];
  line.volume = 0.8;
  line.notes = answer(16);
  p.parts[0].notes = [...answer(0), ...answer(9)];
  const desks = ['voice-s', 'voice-s2'].map((id) => ({
    v: { ...line, id, range: [60, 77] as [number, number] },
    events: [] as (NoteEvent & { midi: number })[],
  }));
  return { s, p, desks, run: () => seatSectionReplies(s, p, desks, [{ start: 15, end: 19 }]) };
}
it('seats a real independent response on an available second desk, without reassigning it to Solo', () => {
  const { s, p, desks, run } = example();
  const before = structuredClone(s);
  expect(run()).toBe(1);
  expect(desks[1].events.map((n) => [n.sourceRef, n.midi, n.start])).toEqual(
    s.parts[1].notes.map((n) => [n.id, n.midi, n.start]),
  );
  expect(s).toEqual(before);
  expect(p.parts[0].notes).toHaveLength(6);
  expect(run()).toBe(0);
});
it.each(['wrong clock', 'busy', 'single occurrence', 'wrong guide', 'manual', 'lead', 'range', 'muted'])(
  'rejects a %s reply',
  (kind) => {
    const { s, p, desks, run } = example();
    if (kind === 'wrong clock') s.tempo++;
    if (kind === 'busy') for (const row of desks) row.events.push(note(17, 65, 1));
    if (kind === 'single occurrence') p.parts[0].notes.splice(0, 3);
    if (kind === 'wrong guide') s.parts[1].notes[1].midi = 71;
    if (kind === 'manual') s.parts[1].notes[1].origin = 'manual';
    if (kind === 'lead') p.parts[0].notes.push(note(17, 56, 1));
    if (kind === 'range') for (const row of desks) row.v.range = [44, 63];
    if (kind === 'muted') s.parts[1].muted = true;
    expect(run()).toBe(0);
  },
);
it('leaves a recorded answer clear above the bass, with no unison or adjacent semitone', () => {
  const { p } = example();
  const [lead, s, a] = p.parts;
  const b = p.parts.find((v) => v.role === 'bass')!;
  const held = { ...note(0, 67, 2), sourceRef: 'anchor' };
  const before = { ...held };
  p.parts = [lead, s, a, b];
  lead.notes = [note(0, 72, 2)];
  s.range = [67, 76];
  a.range = [56, 68];
  a.notes = [held];
  s.notes = [];
  b.notes = [note(0, 56, 2)];
  singChords(p, [
    {
      start: 0,
      end: 2,
      tones: [7, 8, 10, 0, 4],
      band: [
        [7, 10],
        [7, 10],
        [7, 10],
        [7, 10],
      ],
    },
  ]);
  expect(a.notes).toEqual([before]);
  expect(s.notes[0].midi).toBe(70);
});

it('allows a continuing inner voice to move only towards a rising instrumental colour', () => {
  const { p } = example();
  const desk = p.parts[1];
  const line: NoteEvent[] = [];
  desk.range = [60, 65];
  p.parts = [desk];
  const harmony = { start: 0, end: 2, tones: [0, 2, 7] };
  const staticBand = [
    [0, 2],
    [0, 2],
    [0, 2],
    [0, 2],
  ];
  const movingBand = [[0], [0], [2, 0], [2, 0]];
  const draw = (band: number[][]) => {
    desk.notes = line;
    singChords(p, [{ ...harmony, band }]);
    return desk.notes.map((n) => [n.start, n.duration, n.midi]);
  };
  expect(draw(staticBand)).toHaveLength(1);
  // A narrow range leaves the top pitch on the written chord. Invert
  // the observed movement so the other tone rises in the recording.
  const destination = draw(staticBand)[0][2] === 60 ? movingBand : [[2], [2], [0, 2], [0, 2]];
  const movement = draw(destination);
  expect(movement).toHaveLength(2);
  expect(movement.map((n) => n[1])).toEqual([1, 1]);
  expect(draw(destination)).toEqual(movement);
});

it('uses available space between a run and a bass without doubling the lead', () => {
  const { p } = example();
  const [lead, d] = p.parts;
  lead.notes = [note(0, 60, 1), note(1, 62, 1)];
  d.notes = [];
  // A chair cannot sing the whole pad without landing on a solo note.
  d.range = [60, 62];
  p.parts = [lead, d];
  const slot = { start: 0, end: 2, tones: [0, 2, 7], band: [[2], [2], [0], [0]] };
  singChords(p, [slot]);
  expect(d.notes.map((n) => [n.start, n.duration, n.midi])).toEqual([
    [0, 1, 62],
    [1, 1, 60],
  ]);
  d.notes = [];
  singChords(p, [{ ...slot, band: [[0], [0], [2], [2]] }]);
  expect(d.notes).toEqual([]);
});
