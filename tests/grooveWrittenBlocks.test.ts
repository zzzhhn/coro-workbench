import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { arrangeForVoices } from '../src/lib/arrange';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { fromMusicXml, toMusicXml } from '../src/lib/music';
import type { ArrangementOptions, NoteEvent, ScorePart } from '../src/lib/types';

const note = (midi: number, start: number, duration: number): NoteEvent =>
  ({ id: `${start}-${midi}`, midi, start, duration, velocity: .7 });

function example() {
  const score = createBlankProject();
  score.measures = 2;
  const part = (id: string, role: ScorePart['role'], program: number, notes: NoteEvent[]) =>
    ({ ...score.parts[0], id, role, program, notes });
  score.parts = [part('melody', 'lead', 52, [note(77, 0, 1), note(79, 2, 3)]),
    part('keys', 'instrument', 4, [...[60, 64, 67].map(m => note(m, 0, 1.5)),
      ...[62, 65, 69].map(m => note(m, 1.5, 2.5)), note(67, 4, 4)]),
    part('bass', 'bass', 33, [note(48, 0, 1.5), note(50, 1.5, 2.5), note(43, 4, 4)])];
  return score;
}
const opts: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', style: 'pop', difficulty: 'medium',
  percussion: false, transpose: 0, leadPartId: 'melody', bassPartId: 'bass' };
const trial = { ...opts, grooveHarmony: 'written-blocks' as const };

it('follows the written offbeat arrival without changing Solo, Bass or the unsupported next bar', () => {
  const s = example(), a = arrangeForVoices(s, opts), b = arrangeForVoices(s, trial);
  expect(b.chords.slice(0, 2).map(c => [c.start, c.duration, c.symbol])).toEqual([[0, 1.5, 'C'], [1.5, 2.5, 'Dm']]);
  expect(b.chords.filter(c => c.start >= 4)).toEqual(a.chords.filter(c => c.start >= 4));
  expect([b.parts[0], b.parts[4]]).toEqual([a.parts[0], a.parts[4]]);
  expect(b.parts[2].notes).not.toEqual(a.parts[2].notes);
});

it('ignores an arpeggio, a bass pickup alone and a drum staff misread as pitched', () => {
  const s = example();
  s.parts.push({ ...s.parts[1], id: 'kit', name: 'Drumset' });
  s.parts[1].notes = [...[60, 64, 67].map(m => note(m, 0, 1.5)), note(62, 1.5, .5), note(65, 2, .5), note(69, 2.5, 1.5)];
  expect(arrangeForVoices(s, trial).chords).toEqual(arrangeForVoices(s, opts).chords);
});

it('does not overwrite an explicit chord or fill its silent gap', () => {
  const s = example(); s.chords = [{ start: 0, duration: 3, symbol: 'F', pitches: [53, 57, 60] }];
  expect(arrangeForVoices(s, trial).chords).toEqual(s.chords);
  s.chords = [];
  s.source.analysis = { transforms: [], quality: { 'harmony.preserveGaps': true } };
  expect(() => arrangeForVoices(s, trial)).toThrow(/N\.C\./);
});

it('exports an inferred added ninth without turning a minor chord into a major chord', () => {
  const s = example(); s.parts[1].notes.push(note(76, 1.5, 2.5));
  const b = arrangeForVoices(s, trial), xml = toMusicXml(b);
  expect(b.chords[1].symbol).toBe('Dm(add9)');
  expect(xml).toContain('<kind text="m(add9)">minor</kind><degree><degree-value>9</degree-value>');
  expect(fromMusicXml(xml).chords.find(c => c.start === 1.5)?.symbol).toBe('Dm(add9)');
});

it('keeps an ambiguous held color or conflicting second keyboard on the existing harmony', () => {
  const s = example();
  s.parts[1].notes.push(note(68, 0, 3.5));
  expect(arrangeForVoices(s, trial).chords).toEqual(arrangeForVoices(s, opts).chords);
  const other = example();
  other.parts.push({ ...other.parts[1], id: 'keys2', notes: other.parts[1].notes.map(n =>
    n.midi === 65 ? { ...n, midi: 66 } : n) });
  expect(arrangeForVoices(other, trial).chords).toEqual(arrangeForVoices(other, opts).chords);
});

it('preserves a locked passage when regenerating and transposes the inferred change once', () => {
  const s = example(), a = arrangeForVoices(s, opts);
  a.arrangement!.locks = [{ first: 1, last: 1 }];
  const locked = generateArrangementVersion(s, trial, a).project;
  expect(locked.chords.filter(c => c.start < 4)).toEqual(a.chords.filter(c => c.start < 4));
  expect(locked.parts.map(p => p.notes.filter(n => n.start < 4))).toEqual(a.parts.map(p => p.notes.filter(n => n.start < 4)));
  expect(arrangeForVoices(s, { ...trial, transpose: 2 }).chords[1].symbol).toBe('Em');
});
