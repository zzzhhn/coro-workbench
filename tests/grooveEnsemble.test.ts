import { expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import type { ArrangementOptions, NoteEvent } from '../src/lib/types';

function fixture() {
  const source = createDemoProject();
  source.measures = 12;
  source.timeSignature = [4, 4];
  delete source.source.arrangementSections;
  const [lead, bass] = source.parts;
  source.parts = [lead, bass];
  let id = 0;
  const note = (start: number, midi: number, duration: number): NoteEvent =>
    ({ id: 'n' + ++id, sourceRef: 'ink-' + id, start, midi, duration, velocity: .7 });
  lead.notes = [note(8, 72, 2), note(8, 84, 2), note(9, 67, .5), note(10, 65, 1),
    note(10, 74, 1), note(10, 70, 1), note(10, 82, 1), note(12, 67, 1)];
  for (let i = 4; i < 12; i++) lead.notes.push(note(i * 4, i < 7 ? 65 : 79, 2));
  bass.role = 'bass';
  bass.notes = Array.from({ length: 12 }, (_, i) => [
    note(i * 4, 48, 1.5), note(i * 4 + 1.5, 48, .25), note(i * 4 + 1.75, 48, .25),
    note(i * 4 + 2, 43, 1.5), note(i * 4 + 3.5, 43, .5),
  ]).flat();
  source.chords = Array.from({ length: 24 }, (_, i) => ({ start: 2*i, duration: 2,
    symbol: i % 2 ? 'G' : 'C', pitches: i % 2 ? [43,47,50] : [48,52,55] }));
  const opts: ArrangementOptions = { preset: 'solo-satb', style: 'pop', difficulty: 'medium',
    engine: 'groove', transpose: 0, percussion: false, leadPartId: lead.id, bassPartId: bass.id };
  return { source, opts };
}

it('routes written stacks and offset answers once, preserving the highest held voice and independent S2 entries', () => {
  const { source, opts } = fixture();
  const before = structuredClone(source);
  const old = generateArrangementVersion(source, opts).project;
  const settings: ArrangementOptions = { ...opts, divisi: ['S'], vocalSplit: 'upper' };
  const { project } = generateArrangementVersion(source, settings, old);
  expect(source).toEqual(before);
  expect(old.parts[0].notes).toEqual(source.parts[0].notes);
  expect(project.parts[0].notes.slice(0,2).map(n => [n.start,n.duration,n.midi])).toEqual([[8,2,84],[10,1,82]]);
  const split = project.parts.find(p => p.id === 'voice-s2')!;
  expect(split.notes.some(n => !n.sourceRef && n.start >= 16)).toBe(true);
  expect(split.notes.some(n => n.start === 8 && n.midi === 72)).toBe(true);
  const all = project.parts.flatMap(p => p.notes);
  for (const n of source.parts[0].notes) {
    const written = all.filter(m => m.sourceRef === n.sourceRef);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ midi: n.midi, start: n.start, duration: n.duration });
  }
  for (const p of project.parts) expect(p.notes.every((n,i) =>
    !i || p.notes[i-1].start + p.notes[i-1].duration <= n.start + 1e-6)).toBe(true);
  expect(validateProject(project)).toEqual([]);
  expect(generateArrangementVersion(source, settings, project).identical).toBe(true);
  expect(generateArrangementVersion(source, opts, old).identical).toBe(true);
});

it('keeps the opening, downbeats, harmonic changes and other voices intact while varying a repeated riff', () => {
  const { source, opts } = fixture();
  const old = generateArrangementVersion(source, opts).project;
  const settings = { ...opts, bassDevelopment: 'phrase' as const };
  const { project } = generateArrangementVersion(source, settings, old);
  expect(project.parts.slice(0,-1)).toEqual(old.parts.slice(0,-1));
  const bass = project.parts.at(-1)!.notes, prior = old.parts.at(-1)!.notes;
  expect(bass.filter(n => n.start < 8)).toEqual(prior.filter(n => n.start < 8));
  expect(bass).not.toEqual(prior);
  for (const n of prior.filter(n => n.start % 2 === 0))
    expect(bass.some(m => m.start === n.start && m.midi === n.midi)).toBe(true);
  expect(bass.every(n => n.midi! >= 40 && n.midi! <= 55)).toBe(true);
  expect(generateArrangementVersion(source, settings, project).identical).toBe(true);
});

it('cuts only the instrumental tail, retaining the whole source and all earlier locked events', () => {
  const { source, opts } = fixture();
  source.parts[0].notes = source.parts[0].notes.filter(n => n.start < 32);
  const before = structuredClone(source);
  const full = generateArrangementVersion(source, opts).project;
  full.arrangement!.locks = [{ first: 4, last: 5 }];
  const settings = { ...opts, grooveEndBar: 9 };
  const cut = generateArrangementVersion(source, settings, full).project;
  expect(source).toEqual(before);
  expect(cut.measures).toBe(9);
  expect(full.measures).toBe(12);
  expect(cut.arrangement?.measureMap).toEqual([1,2,3,4,5,6,7,8,9]);
  expect(cut.arrangement?.locks).toEqual(full.arrangement?.locks);
  expect(cut.arrangement?.plan?.sections.reduce((n,s) => n + s.bars, 0)).toBe(9);
  for (const e of [...cut.parts.flatMap(p => p.notes), ...cut.chords]) expect(e.start + e.duration).toBeLessThanOrEqual(36);
  expect(generateArrangementVersion(source, settings, cut).identical).toBe(true);
  expect(generateArrangementVersion(source, opts, cut).project.measures).toBe(12);
  expect(() => generateArrangementVersion(source, { ...opts, grooveEndBar: 6 }, full)).toThrow(/主唱/);
  full.arrangement!.locks = [{ first: 10, last: 11 }];
  expect(() => generateArrangementVersion(source, settings, full)).toThrow(/锁定/);
});
