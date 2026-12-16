import { describe, expect, it } from 'vitest';
import { arrangeForVoices } from '../src/lib/arrange';
import { mapArrangementBeat } from '../src/lib/arrangementForm';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { createBlankProject } from '../src/lib/demo';
import { duplicateMeasure } from '../src/lib/editor';
import { deleteMeasures, insertMeasures } from '../src/lib/measures';
import { validateProject } from '../src/lib/music';
import { createProjectBundle, importProjectBundle } from '../src/lib/projectBundle';
import { copyRange, pasteClip } from '../src/lib/rangeEdit';
import type { ArrangementOptions, NoteEvent, ScoreProject } from '../src/lib/types';

const options: ArrangementOptions = { preset: 'solo-satb', style: 'pop', difficulty: 'medium',
  percussion: false, transpose: 0, leadPartId: 'lead', engine: 'source-chant', sourceInterludes: 'compact' };
const note = (id: string, midi: number, start: number, duration: number, lyric?: string): NoteEvent =>
  ({ id, midi, start, duration, velocity: 0.75, lyric });

function song(bar = 4): ScoreProject {
  const project = createBlankProject();
  project.measures = 18;
  project.tempo = 72;
  project.timeSignature = [bar, 4];
  const part = project.parts[0];
  project.parts = [
    { ...part, id: 'lead', role: 'lead', program: 52, notes: [
      note('opening', 64, 2 * bar, 2, 'One'), note('held', 67, 3 * bar, bar + 0.25),
      note('pickup', 62, 13 * bar + bar - 0.25, 0.25, 'Back'), note('return', 64, 14 * bar, bar, 'home'),
    ] },
    { ...part, id: 'piano', program: 0, role: 'instrument', notes: Array.from({ length: 18 }, (_, i) =>
      [60, 64, 67].map((pitch, j) => note(`p${i}-${j}`, pitch, i * bar, bar))).flat() },
    { ...part, id: 'bass', program: 0, role: 'bass', notes: Array.from({ length: 18 }, (_, i) =>
      note(`b${i}`, 48, i * bar, bar)) },
    { ...part, id: 'hook', program: 48, role: 'instrument', notes: [
      note('hook-a', 72, 12 * bar, 1), note('hook-b', 76, 12 * bar + 1, 1),
      note('hook-c', 79, 12 * bar + 2, bar - 2),
    ] },
  ];
  project.source.arrangementSections = [
    { id: 'intro', kind: 'intro', label: 'Intro', startBar: 1, bars: 2, energy: 1, texture: 'pad', bass: 'sustain' },
    { id: 'solo', kind: 'verse', label: 'Solo', startBar: 3, bars: 3, energy: 2, texture: 'pad', bass: 'sustain' },
    { id: 'break', kind: 'interlude', label: 'Break', startBar: 6, bars: 8, energy: 2, texture: 'pad', bass: 'sustain' },
    { id: 'return', kind: 'chorus', label: 'Return', startBar: 14, bars: 5, energy: 3, texture: 'pad', bass: 'sustain' },
  ];
  return project;
}

const pitched = (notes: NoteEvent[]) => notes.filter(n => n.midi !== null);
const content = ({ id: _id, ...event }: NoteEvent) => event;

describe('source-chant instrumental transitions', () => {
  it.each([3, 4])('shortens an internal instrumental gap and sings its identifiable hook in %i/4', bar => {
    const source = song(bar);
    const original = structuredClone(source);
    const full = arrangeForVoices(source, { ...options, sourceInterludes: undefined });
    const compact = arrangeForVoices(source, options);
    const map = compact.arrangement!.measureMap!;
    expect(compact.measures).toBeLessThan(full.measures);
    expect(compact.tempo).toBe(full.tempo);
    expect(compact.timeSignature).toEqual(full.timeSignature);
    expect(map.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(map.slice(-6)).toEqual([13, 14, 15, 16, 17, 18]);
    expect(compact.arrangement!.plan!.sections.map(section => map[section.startBar - 1])).toEqual([1, 3, 6, 14]);
    expect(compact.source.arrangementSections).toEqual(compact.arrangement!.plan!.sections);
    expect(pitched(compact.parts[0].notes).map(n => content({ ...n, start: mapArrangementBeat(compact, full, n.start) })))
      .toEqual(pitched(full.parts[0].notes).map(content));
    const hook = pitched(compact.parts[1].notes).filter(n => n.id.startsWith('interlude-voice-s-hook'));
    expect(hook.map(n => n.midi! % 12)).toEqual([0, 4, 7]);
    expect(hook.every(n => n.duration * 60 / compact.tempo >= 0.42)).toBe(true);
    const pickup = pitched(compact.parts[0].notes).find(n => n.lyric === 'Back')!.start;
    const backed = compact.parts.slice(1).flatMap(p => pitched(p.notes)).filter(n => n.start < pickup);
    expect(pickup - Math.max(...backed.map(n => n.start + n.duration))).toBeGreaterThanOrEqual(0.3 * compact.tempo / 60);
    const omitted = Array.from({ length: full.measures }, (_, i) => i + 1).find(i => !map.includes(i))!;
    expect(map[Math.floor(mapArrangementBeat(full, compact, (omitted - 1) * bar + 0.25) / bar)]!).toBeGreaterThan(omitted);
    expect(validateProject(compact)).toEqual([]);
    expect(source).toEqual(original);
  });

  it('keeps sparse gaps uncut and protects a second written vocal line', () => {
    const sparse = song();
    for (const part of sparse.parts.slice(1))
      part.notes = part.notes.filter(n => n.start < 20 || n.start >= 56);
    expect(arrangeForVoices(sparse, options).measures).toBe(sparse.measures);
    const vocal = song();
    vocal.parts[3].notes = [note('second-vocal', 67, 27, 20, 'Second line')];
    expect(arrangeForVoices(vocal, options).measures).toBe(vocal.measures);
  });

  it('moves locked notes and chords with their source bar, including during round trips', () => {
    const source = song();
    const full = generateArrangementVersion(source, { ...options, sourceInterludes: 'preserve' }).project;
    full.arrangement!.locks = [{ first: 2, last: 3 }, { first: 15, last: 16 }];
    full.parts[1].notes.push(note('accepted', 67, 62.75, 1.5));
    full.parts[1].notes.sort((a, b) => a.start - b.start);
    const compact = generateArrangementVersion(source, options, full).project;
    expect(compact.measures).toBeLessThan(full.measures);
    const locked = compact.arrangement!.locks!;
    expect(compact.arrangement!.measureMap![locked[1].first - 1]).toBe(15);
    expect(compact.parts[1].notes.find(n => n.id === 'accepted')?.start).toBe(mapArrangementBeat(full, compact, 62.75));
    const from = 56, to = 64;
    const range = (n: { start: number; duration: number }) => n.start < to && n.start + n.duration > from;
    expect(compact.chords.filter(n => range({ ...n, start: mapArrangementBeat(compact, full, n.start) }))
      .map(n => ({ ...n, start: mapArrangementBeat(compact, full, n.start) }))).toEqual(full.chords.filter(range));
    expect(generateArrangementVersion(source, options, compact).identical).toBe(true);
    const expanded = generateArrangementVersion(source, { ...options, sourceInterludes: 'preserve' }, compact).project;
    expect(expanded.arrangement!.locks).toEqual(full.arrangement!.locks);
    expect(expanded.parts[1].notes.filter(range)).toEqual(full.parts[1].notes.filter(range));
    expect(expanded.chords.filter(range)).toEqual(full.chords.filter(range));
  });

  it('keeps source coordinates through insertion, copying, pasting and deletion', () => {
    const source = song();
    const arrangement = arrangeForVoices(source, options);
    const original = arrangement.arrangement!.measureMap!;
    const inserted = insertMeasures(arrangement, 2).project;
    expect(inserted.arrangement!.measureMap!.slice(0, 3)).toEqual([1, null, 2]);
    expect(mapArrangementBeat(inserted, source, 4.5)).toBe(4);
    const copied = duplicateMeasure(inserted, 3);
    expect(copied.arrangement!.measureMap!.slice(0, 5)).toEqual([1, null, 2, null, 3]);
    expect(validateProject(copied)).toEqual([]);
    const deleted = deleteMeasures(deleteMeasures(copied, 4).project, 2).project;
    expect(deleted.arrangement!.measureMap).toEqual(original);
    const partIds = deleted.parts.map(p => p.id);
    const clip = copyRange(deleted, { partIds, startBar: 3, endBar: 3 });
    const pasted = pasteClip(deleted, clip, partIds[0], 2, 'insert').project;
    expect(pasted.arrangement!.measureMap).toEqual([1, null, ...original.slice(1)]);
    expect(pasted.arrangement!.plan!.sections.reduce((bars, section) => bars + section.bars, 0)).toBe(pasted.measures);
  });

  it('persists a compact version and its source coordinates with its full-form comparison', async () => {
    const source = song();
    const comparison = generateArrangementVersion(source, { ...options, sourceInterludes: 'preserve' }).project;
    comparison.arrangement!.locks = [{ first: 15, last: 16 }];
    const arrangement = generateArrangementVersion(source, options, comparison).project;
    const bytes = await createProjectBundle({ source, arrangement, comparison, active: 'arrangement', savedAt: new Date().toISOString() }, false);
    const saved = await importProjectBundle(new File([Uint8Array.from(bytes)], 'interludes.coro'));
    expect(saved.arrangement!.arrangement).toEqual(arrangement.arrangement);
    expect(saved.comparison!.arrangement).toEqual(comparison.arrangement);
    expect(mapArrangementBeat(saved.arrangement!, saved.comparison!, (arrangement.measures - 1) * 4 + 0.5)).toBe(68.5);
  });
});
