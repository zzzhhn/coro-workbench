import { describe, expect, it } from 'vitest';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { createBlankProject } from '../src/lib/demo';
import type { ArrangementOptions, ArrangementSectionPlan, NoteEvent, ScoreProject } from '../src/lib/types';

const note = (midi: number, start: number, duration: number): NoteEvent => ({
  id: `note-${midi}-${start}`, midi, start, duration, velocity: 0.7,
});
const notesWithoutIds = (notes: NoteEvent[]) => notes.map(({ id: _id, ...rest }) => rest);

function options(source: ScoreProject, engine: ArrangementOptions['engine']): ArrangementOptions {
  return { engine, preset: 'solo-satb', style: 'jazz', difficulty: 'medium', transpose: 0,
    percussion: false, leadPartId: source.parts[0].id };
}

const section = (kind: ArrangementSectionPlan['kind'], startBar: number, bars: number, energy: ArrangementSectionPlan['energy']): ArrangementSectionPlan => ({
  id: `${kind}-${startBar}`, label: kind, kind, startBar, bars, energy, texture: 'pad', bass: 'sustain', rationale: '',
});

describe('source phrase arrangements', () => {
  it('takes the tenor strike from the guitar, follows a passing bass, and releases the short chord together', () => {
    const source = createBlankProject();
    source.tempo = 75;
    source.measures = 3;
    source.parts[0].notes = [note(72, 2, 1), { ...note(69, 7.75, 1), lyric: 'ah' }];
    const guitar = { ...source.parts[0], id: 'guitar', name: 'Guitar', role: 'instrument' as const, program: 25,
      notes: [note(53, 0, 2), note(63, 0.75, 0.5), note(56, 0.75, 0.5), note(52, 4, 3),
        note(58, 4.5, 2.5), note(61, 5, 2), note(67, 5.5, 1.5), note(53, 8, 2)] };
    source.parts.push(guitar);
    source.chords = [
      { symbol: 'Fm9', pitches: [53, 56, 63, 67], start: 0, duration: 4 },
      { symbol: 'Edim7', pitches: [52, 55, 58, 61], start: 4, duration: 2.25 },
      { symbol: 'Edim7/C', pitches: [48, 52, 55, 58, 61], start: 6.25, duration: 0.75 },
      { symbol: 'Fm9', pitches: [53, 56, 63, 67], start: 8, duration: 4 },
    ];
    source.source.arrangementSections = [section('verse', 1, 2, 2), section('chorus', 3, 1, 4)];
    const legacy = options(source, 'jazz-ballad');
    const fresh = { ...legacy, balladPhrasing: 'source-phrases' as const };
    const before = generateArrangementVersion(source, legacy).project;
    const after = generateArrangementVersion(source, fresh).project;
    expect(notesWithoutIds(after.parts[0].notes)).toEqual(notesWithoutIds(before.parts[0].notes));
    expect(after.chords).toEqual(before.chords);
    expect(after.arrangement?.plan).toEqual(before.arrangement?.plan);
    expect(after.parts[3].notes[0].start).toBe(0.75);
    expect(after.parts[4].notes).toContainEqual(expect.objectContaining({ start: 6.25, duration: 0.75, midi: 48 }));
    expect(after.parts.slice(1).flatMap(part => part.notes).every(n => n.start >= 8 || n.start + n.duration <= 7)).toBe(true);
    guitar.notes.slice(1, 3).forEach(n => { n.start += 0.5; });
    expect(generateArrangementVersion(source, fresh).project.parts[3].notes[0].start).toBe(1.25);
    expect(generateArrangementVersion(source, legacy, before).identical).toBe(true);
  });

  it('starts the piano bass before the upper answer and gives the downbeat to Solo and the lower parts', () => {
    const source = createBlankProject();
    source.tempo = 55;
    source.measures = 5;
    source.timeSignature = [2, 4];
    source.parts[0].notes = [note(61, 2, 2), { ...note(70, 8, 2), lyric: 'ah' }];
    source.chords = [
      { symbol: 'Bbm', pitches: [46, 53, 61], start: 0, duration: 2 },
      { symbol: 'Aadd9', pitches: [45, 49, 52, 59], start: 2, duration: 2 },
      { symbol: 'Badd9', pitches: [47, 49, 51, 54], start: 4, duration: 2 },
      { symbol: 'Eb5/Bb', pitches: [46, 51, 58], start: 6, duration: 0.75 },
      { symbol: 'F/C', pitches: [48, 53, 57], start: 6.75, duration: 1.25 },
      { symbol: 'Bbm', pitches: [46, 53, 61], start: 8, duration: 2 },
    ];
    const piano = { ...source.parts[0], id: 'piano-comp', name: 'Piano', role: 'instrument' as const, program: 0,
      notes: [note(63, 4, 2), note(66, 4, 2)] };
    const bass = { ...piano, id: 'bass', name: 'Piano bass', role: 'bass' as const,
      notes: [note(46, 0, 2), note(45, 2, 2), note(47, 4, 2), note(46, 6, 0.75), note(48, 6.75, 1.25), note(46, 8, 2)] };
    source.parts.push(piano, bass);
    source.source.arrangementSections = [section('intro', 1, 1, 1), section('bridge', 2, 3, 2), section('chorus', 5, 1, 4)];
    const legacy = options(source, 'lyrical');
    const fresh = { ...legacy, balladPhrasing: 'source-phrases' as const };
    const before = generateArrangementVersion(source, legacy).project;
    const after = generateArrangementVersion(source, fresh).project;
    expect(notesWithoutIds(after.parts[0].notes)).toEqual(notesWithoutIds(before.parts[0].notes));
    expect(after.chords).toEqual(before.chords);
    expect(after.parts[1].notes.some(n => n.start === 4.5)).toBe(true);
    expect(after.parts[4].notes).toContainEqual(expect.objectContaining({ start: 6.75, duration: 0.75, midi: 48 }));
    expect(after.parts.slice(1).flatMap(part => part.notes).every(n => n.start >= 8 || n.start + n.duration <= 7.5)).toBe(true);
    expect(after.parts.slice(1).map(part => part.notes.find(n => n.start >= 8)?.start)).toEqual([9, 8.5, 8, 8]);
    expect(generateArrangementVersion(source, fresh, after).identical).toBe(true);
  });
});
