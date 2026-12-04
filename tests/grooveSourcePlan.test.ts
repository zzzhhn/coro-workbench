import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { arrangeForVoices } from '../src/lib/arrange';
import { sourcePlanChords } from '../src/lib/grooveSourcePlan';
import type { ArrangementOptions, NoteEvent, ScorePart } from '../src/lib/types';

const note = (midi: number, start: number, duration: number): NoteEvent =>
  ({ id: `${start}-${midi}-${duration}`, midi, start, duration, velocity: .7 });

function source() {
  const score = createBlankProject();
  score.measures = 2;
  const part = (id: string, role: ScorePart['role'], program: number, notes: NoteEvent[]) =>
    ({ ...score.parts[0], id, name: id, role, program, notes });
  score.parts = [
    part('lead', 'lead', 52, [note(76, 0, 2), note(79, 2, 2), note(74, 4, 4)]),
    // C with a held B (maj7), then G7 with its third and seventh.
    part('keys', 'instrument', 4, [...[60, 64, 67, 71].map(m => note(m, 0, 4)), ...[59, 62, 65, 67].map(m => note(m, 4, 4))]),
    part('bass', 'bass', 33, [note(48, 0, 4), note(43, 4, 4)]),
  ];
  return score;
}
const options: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', style: 'pop', difficulty: 'medium',
  percussion: false, transpose: 0, leadPartId: 'lead', bassPartId: 'bass' };

it('reads chords and held colours from the accompaniment, not a bar-wide histogram', () => {
  const s = source();
  const chords = sourcePlanChords(s, [], 'lead');
  expect(chords.map(c => [c.start, c.duration, c.symbol])).toEqual([[0, 4, 'Cmaj7'], [4, 4, 'G7']]);
  expect(chords[0].pitches.map(p => p % 12)).toEqual([0, 4, 7, 11]);
});

it('only affects the opted-in groove mode and keeps Solo and an explicit chord track', () => {
  const s = source();
  const plain = arrangeForVoices(s, options);
  const planned = arrangeForVoices(s, { ...options, grooveHarmony: 'source-plan' });
  expect(planned.parts[0]).toEqual(plain.parts[0]);
  expect(planned.arrangement!.options.grooveHarmony).toBe('source-plan');
  const written = { ...s, chords: [{ start: 0, duration: 8, symbol: 'F', pitches: [53, 57, 60] }] };
  expect(arrangeForVoices(written, { ...options, grooveHarmony: 'source-plan' }).chords).toEqual(written.chords);
});

it('never lets an upper voice sit a minor ninth from the melody on a chord change', () => {
  const s = source();
  s.parts[0].notes = [note(76, 0, 4), note(73, 4, 4)];
  const result = arrangeForVoices(s, { ...options, grooveHarmony: 'source-plan' });
  for (const voice of result.parts.slice(1, 4))
    for (const n of voice.notes.filter(n => n.midi !== null))
      for (const m of result.parts[0].notes.filter(m => m.midi !== null && m.start < n.start + n.duration && n.start < m.start + m.duration))
        expect([1, 13]).not.toContain(Math.abs(n.midi! - m.midi!));
});

it('names the chord the singers receive and spells roots in the key', () => {
  const s = source();
  // An A-flat triad under a held G is an Abmaj7, not a plain Ab.
  s.key = 'Eb';
  s.parts[0].notes = [note(72, 0, 4), note(77, 4, 4)];
  s.parts[1].notes = [...[56, 60, 63].map(m => note(m, 0, 4)), note(67, 0, 4), ...[61, 65, 68].map(m => note(m, 4, 4))];
  s.parts[2].notes = [note(44, 0, 4), note(49, 4, 4)];
  const chords = sourcePlanChords(s, [], 'lead');
  expect(chords.map(c => c.symbol)).toEqual(['Abmaj7', 'Db']);
  // Without readable accompaniment the bar-level fallback still reads in flats.
  s.parts = [s.parts[0]];
  const fallback = [{ start: 0, duration: 8, symbol: 'C#m7/G#', pitches: [49, 52, 56, 59] }];
  expect(sourcePlanChords(s, fallback, 'lead').map(c => c.symbol)).toEqual(['Dbm7/Ab']);
});

it('sings the band\'s written add9 only when the printed-colours option is on', () => {
  const s = source();
  // C triad with a held D (add9) under a lead on G, then G.
  s.parts[0].notes = [note(79, 0, 4), note(79, 4, 4)];
  s.parts[1].notes = [...[60, 64, 67].map(m => note(m, 0, 8)), note(62, 0, 8)];
  s.parts[2].notes = [note(48, 0, 8)];
  const base = { ...options, grooveHarmony: 'source-plan' as const };
  const sung = (o: ArrangementOptions) => new Set(arrangeForVoices(s, o).parts.slice(1, 4)
    .flatMap(p => p.notes.filter(n => n.midi !== null && n.start < 4).map(n => n.midi! % 12)));
  expect(sung({ ...base, harmonyColours: 'printed' }).has(2)).toBe(true);
  const plain = arrangeForVoices(s, base), coloured = arrangeForVoices(s, { ...base, harmonyColours: 'printed' });
  expect(coloured.parts[0]).toEqual(plain.parts[0]);
  expect(coloured.parts[4].notes).toEqual(plain.parts[4].notes);
  expect(coloured.chords).toEqual(plain.chords);
});

it('spells inferred chord roots with flats in flat keys and keeps C major spelling', async () => {
  const { inferChords } = await import('../src/lib/arrange');
  const s = source();
  s.parts = [s.parts[0], { ...s.parts[1], notes: [61, 65, 68].map(m => note(m, 0, 4)) },
    { ...s.parts[2], notes: [note(37, 0, 4), note(46, 4, 4)] }];
  s.parts[1].notes.push(...[58, 62, 65].map(m => note(m, 4, 4)));
  s.key = 'Eb';
  expect(inferChords(s).map(c => c.symbol)).toEqual(['Db', 'Bb']);
  s.key = 'C';
  expect(inferChords(s).map(c => c.symbol)).toEqual(['C#', 'Bb']);
});

it('open colours keep a major add9 but skip a minor ninth that rubs against the third', () => {
  const build = (third: number) => {
    const s = source();
    s.parts[0].notes = [note(79, 0, 8)];
    s.parts[1].notes = [...[60, third, 67].map(m => note(m, 0, 8)), note(62, 0, 8)];
    s.parts[2].notes = [note(48, 0, 8)];
    return s;
  };
  const sung = (s: ReturnType<typeof source>, harmonyColours: ArrangementOptions['harmonyColours']) =>
    new Set(arrangeForVoices(s, { ...options, grooveHarmony: 'source-plan', harmonyColours }).parts.slice(1, 4)
      .flatMap(p => p.notes.filter(n => n.midi !== null && n.start < 4).map(n => n.midi! % 12)));
  // C major add9: D is a whole step from E, so the open option keeps it.
  expect(sung(build(64), 'open').has(2)).toBe(true);
  // C minor add9: D is a semitone under E-flat, so only 'printed' sings it.
  expect(sung(build(63), 'printed').has(2)).toBe(true);
  expect(sung(build(63), 'open').has(2)).toBe(false);
});
