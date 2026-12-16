import { expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { beatsPerBar } from '../src/lib/music';
import type { ArrangementOptions, ChordEvent, NoteEvent } from '../src/lib/types';

it.each([[3, 4], [6, 8]] as const)('follows the singer and the source bass in %i/%i', (top, bottom) => {
  const source = createDemoProject();
  source.timeSignature = [top, bottom];
  source.measures = 8;
  delete source.source.arrangementSections;
  const bar = beatsPerBar(source);
  const note = (start: number, midi: number, duration: number): NoteEvent =>
    ({ id: String(start), midi, start, duration, velocity: .7, origin: 'manual' });
  const sourceLead = source.parts[0], sourceBass = source.parts[1];
  source.parts = [sourceLead, sourceBass];
  sourceLead.notes = [];
  sourceBass.notes = [];
  sourceBass.role = 'bass';
  for (let i = 0; i < source.measures; i++) {
    sourceLead.notes.push(note(i * bar, i < 4 ? 62 : 74, 1), note(i * bar + 1, i < 4 ? 62 : 74, 1.5));
    sourceBass.notes.push(note(i * bar, 38, 1), note(i * bar + 1.5, 50, .5), note(i * bar + 2, 45, 1));
  }
  const chord: ChordEvent = { ...source.chords[0], symbol: 'D', pitches: [50, 54, 57], start: 0, duration: 8 * bar };
  source.chords = [chord];
  const options: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', style: 'pop', difficulty: 'medium',
    transpose: 0, leadPartId: sourceLead.id, bassPartId: sourceBass.id, percussion: false };
  const base = generateArrangementVersion(source, options).project;
  const responsive = { ...options, groovePhrasing: 'responsive' as const };
  const result = generateArrangementVersion(source, responsive, base).project;
  expect(result.parts[0].notes).toEqual(base.parts[0].notes);
  expect(result.chords).toEqual(base.chords);
  expect(generateArrangementVersion(source, responsive, result).identical).toBe(true);
  const bass = result.parts.at(-1)!.notes;
  const soprano = result.parts[1].notes;
  for (const patch of [0, 4 * bar]) expect(soprano.some(n => n.start >= patch && n.start < patch + 4 * bar)).toBe(true);
  expect(bass.filter(n => n.start < 4*bar).length).toBeLessThan(bass.filter(n => n.start >= 4*bar).length);
  for (let i = 0; i < 8; i++) expect(bass.some(n => n.start === i*bar && n.midi! % 12 === 2)).toBe(true);
  expect(generateArrangementVersion(source, options, base).identical).toBe(true);

  // A short repeated syllable is evidence for an entry, not the singer's
  // required subdivision. Use the pulse of the written meter for the vowel.
  sourceLead.notes[0].duration = .75;
  sourceLead.notes[1].start = .75;
  const oldTiming = generateArrangementVersion(source, responsive).project;
  const pulseOptions = { ...options, groovePhrasing: 'pulse' as const };
  const pulse = generateArrangementVersion(source, pulseOptions).project;
  expect(oldTiming.parts[1].notes[0].start).toBe(.75);
  expect(pulse.parts[1].notes[0].start).toBe(bottom === 8 ? 1.5 : 1);
  for (const index of [0, 2, 3, 4]) expect(pulse.parts[index].notes).toEqual(oldTiming.parts[index].notes);
  expect(generateArrangementVersion(source, pulseOptions, pulse).identical).toBe(true);
});

it('revoices only the answering soprano inside the requested phrase', () => {
  const source = createDemoProject();
  source.timeSignature = [4, 4];
  source.measures = 6;
  delete source.source.arrangementSections;
  const lead = source.parts[0];
  source.parts = [lead];
  const note = (start: number, midi: number, duration: number): NoteEvent =>
    ({ id: 'lead-' + start, start, duration, midi, velocity: .7, origin: 'manual' });
  lead.notes = Array.from({ length: 6 }, (_, i) => [
    note(i * 4 + .5, 62, .75), note(i * 4 + 1.25, 62, 1), note(i * 4 + 3, 64, .75),
  ]).flat();
  const harmony = [[50, 54, 57], [55, 59, 62], [57, 61, 64]];
  const symbols = ['D', 'G', 'A'];
  source.chords = Array.from({ length: 12 }, (_, i) => ({ ...source.chords[0], id: 'chord-' + i,
    start: 2*i, duration: 2, symbol: symbols[i%3], pitches: harmony[i%3] }));
  const options: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', groovePhrasing: 'pulse',
    style: 'pop', difficulty: 'medium', transpose: 0, leadPartId: lead.id, percussion: false };
  const base = generateArrangementVersion(source, options).project;
  const selected = { ...options, sopranoPhrase: { first: 2, last: 5 } };
  const result = generateArrangementVersion(source, selected, base).project;
  for (const i of [0, 2, 3, 4]) expect(result.parts[i]).toEqual(base.parts[i]);
  const outside = (notes: NoteEvent[]) => notes.filter(n => n.start < 4 || n.start + n.duration > 20);
  expect(outside(result.parts[1].notes)).toEqual(outside(base.parts[1].notes));
  expect(result.parts[1].notes).not.toEqual(base.parts[1].notes);
  expect(generateArrangementVersion(source, selected, result).identical).toBe(true);

  // A repeated lead phrase is realized against its own chords. Both
  // occurrences need independent, stable note IDs after bundle reload.
  source.measures = 8;
  const repeat = <T extends { start: number }>(events: T[]) =>
    events.filter(n => n.start < 16).concat(events.filter(n => n.start < 16)
      .map(n => ({ ...n, ...('id' in n ? { id: n.id + '-return' } : {}), start: n.start + 16 })));
  lead.notes = repeat(lead.notes);
  source.chords = repeat(source.chords);
  const anchor = { ...options, sopranoPhrase: { first: 1, last: 4 } };
  const one = generateArrangementVersion(source, anchor).project;
  const all = { ...anchor, sopranoDevelopment: 'whole-song' as const };
  const developed = generateArrangementVersion(source, all, one).project;
  for (const i of [0, 2, 3, 4]) expect(developed.parts[i]).toEqual(one.parts[i]);
  const notes = developed.parts[1].notes;
  expect(notes.some(n => n.start >= 16 && n.id.startsWith('groove-s-answer-at-'))).toBe(true);
  expect(new Set(notes.map(n => n.id)).size).toBe(notes.length);
  expect(generateArrangementVersion(source, all, JSON.parse(JSON.stringify(developed))).identical).toBe(true);
});
