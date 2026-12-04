import { expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { ensembleSoprano, sopranoEnsembleMetrics } from '../src/lib/ensembleSoprano';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import type { ArrangementOptions, ChordEvent, NoteEvent, ScorePart, ScoreProject } from '../src/lib/types';

const note = (id: string, start: number, midi: number, duration: number): NoteEvent =>
  ({ id, start, midi, duration, velocity: .6, origin: 'arranged' });
const part = (id: string, role: ScorePart['role'], notes: Array<[number, number, number]>): ScorePart => ({
  id, name: id, shortName: id, role, clef: 'treble', program: 52, instrument: 'choir_aahs', color: '#000',
  muted: false, solo: false, volume: .6, notes: notes.map(([start, midi, duration], i) => note(`${id}-${i}`, start, midi, duration)),
});
const chord = (start: number, duration: number, symbol: string, pitches: number[]): ChordEvent => ({ start, duration, symbol, pitches });

function workshopTake() {
  const source = createDemoProject();
  source.timeSignature = [4, 4];
  source.measures = 2;
  source.tempo = 120;
  source.chords = [chord(0, 4, 'Cadd9', [48, 52, 55, 62]), chord(4, 4, 'G', [43, 47, 50])];
  source.parts = [
    part('solo', 'lead', [[0, 69, 4], [4, 67, 4]]),
    part('voice-s', 'harmony', [[.75, 72, 1.25], [3, 74, 1], [4, 74, 2]]),
    part('voice-a', 'harmony', [[0, 64, 4], [4, 62, 4]]),
    part('voice-t', 'harmony', [[0, 55, 4], [4, 59, 4]]),
    part('voice-b', 'bass', [[0, 48, 4], [4, 43, 4]]),
  ];
  return source;
}

it('shares an inner-voice entry, preserving the pickup into a shared sustained downbeat', () => {
  const take = workshopTake();
  const before = structuredClone(take);
  const result = ensembleSoprano(take);
  expect(take).toEqual(before);
  expect(result.parts[1].notes[0].start).toBe(0);
  expect(result.parts[1].notes.slice(1)).toEqual(take.parts[1].notes.slice(1));
  for (const i of [0, 2, 3, 4]) expect(result.parts[i]).toEqual(take.parts[i]);
  expect(sopranoEnsembleMetrics(result, 0, 8).withInner).toBeGreaterThan(sopranoEnsembleMetrics(take, 0, 8).withInner);
  expect(ensembleSoprano(result)).toEqual(result);
});

it('joins a common tone in a safe gap while preserving syllables and written articulations', () => {
  const take = workshopTake();
  const phrase = [note('one', 0, 72, 1), note('two', 2.5, 72, .5)];
  take.parts[1].notes = phrase;
  expect(ensembleSoprano(take).parts[1].notes).toHaveLength(1);
  phrase[1].lyric = 'da';
  expect(ensembleSoprano(take).parts[1].notes).toHaveLength(2);
});

it('stays optional on the groove engine and only changes the soprano', () => {
  const source = createDemoProject();
  source.timeSignature = [4, 4];
  source.measures = 6;
  delete source.source.arrangementSections;
  const lead = source.parts[0];
  source.parts = [lead];
  lead.notes = Array.from({ length: 6 }, (_, i) => [
    note('lead-a' + i, i * 4 + .5, 62, .75), note('lead-b' + i, i * 4 + 1.25, 62, 1), note('lead-c' + i, i * 4 + 3, 64, .75),
  ]).flat();
  const harmony = [[50, 54, 57], [55, 59, 62], [57, 61, 64]];
  const symbols = ['D', 'G', 'A'];
  source.chords = Array.from({ length: 12 }, (_, i) => chord(2 * i, 2, symbols[i % 3], harmony[i % 3]));
  const options: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', groovePhrasing: 'pulse',
    style: 'pop', difficulty: 'medium', transpose: 0, leadPartId: lead.id, percussion: false };
  const base = generateArrangementVersion(source, options).project;
  const ensemble = { ...options, sopranoEnsemble: 'choir' as const };
  const result = generateArrangementVersion(source, ensemble, base).project;
  for (const i of [0, 2, 3, 4]) expect(result.parts[i]).toEqual(base.parts[i]);
  expect(result.parts[1].notes).toEqual(ensembleSoprano(base).parts[1].notes);
  expect(result.arrangement?.options.sopranoEnsemble).toBe('choir');
  expect(generateArrangementVersion(source, ensemble, result).identical).toBe(true);
  expect(generateArrangementVersion(source, options, base).identical).toBe(true);
});

it('fills the soprano under the solo instead of only answering, and adds no foreign tone', () => {
  const source = createDemoProject();
  source.timeSignature = [4, 4];
  source.measures = 6;
  delete source.source.arrangementSections;
  const lead = source.parts[0];
  source.parts = [lead];
  lead.notes = Array.from({ length: 6 }, (_, i) => [
    note('lead-a' + i, i * 4 + .5, 62, .75), note('lead-b' + i, i * 4 + 1, 64, 1), note('lead-c' + i, i * 4 + 3, 65, .75),
  ]).flat();
  const harmony = [[50, 54, 57], [55, 59, 62], [57, 61, 64]];
  const symbols = ['D', 'G', 'A'];
  source.chords = Array.from({ length: 12 }, (_, i) => chord(2 * i, 2, symbols[i % 3], harmony[i % 3]));
  const options: ArrangementOptions = { preset: 'solo-satb', engine: 'groove', groovePhrasing: 'pulse',
    style: 'pop', difficulty: 'medium', transpose: 0, leadPartId: lead.id, percussion: false };
  const answering = generateArrangementVersion(source, options).project;
  const filling = generateArrangementVersion(source, { ...options, sopranoEnsemble: 'choir' }).project;
  const sounding = (project: typeof answering) =>
    project.parts[1].notes.filter((n) => n.midi !== null).reduce((sum, n) => sum + n.duration, 0);
  expect(sounding(filling)).toBeGreaterThan(sounding(answering));
  // Every soprano pitch still belongs to the chord sounding under it.
  const chords = filling.chords.filter((c) => c.pitches.length);
  for (const n of filling.parts[1].notes) {
    if (n.midi === null) continue;
    const under = chords.find((c) => c.start <= n.start + 1e-6 && c.start + c.duration > n.start + 1e-6);
    if (under) expect(under.pitches.map((p) => ((p % 12) + 12) % 12)).toContain(((n.midi % 12) + 12) % 12);
  }
});
