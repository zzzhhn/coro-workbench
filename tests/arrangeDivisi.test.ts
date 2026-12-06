import abcjs from 'abcjs';
import { describe, expect, it } from 'vitest';
import { arrangeDivisi } from '../src/lib/arrangeDivisi';
import { createBlankProject } from '../src/lib/demo';
import { fromMusicXml, toAbc, toMusicXml, validateProject } from '../src/lib/music';
import type { NoteEvent, ScorePart } from '../src/lib/types';
import { vocalPhrases } from '../src/lib/vocalBreathing';

function fixture() {
  const project = createBlankProject();
  project.tempo = 96;
  project.measures = 24;
  const prototype = project.parts[0];
  const make = (id: string, role: ScorePart['role'], pitches: [number, number]) => ({
    ...prototype, id, name: id, shortName: id, role,
    notes: Array.from({ length: project.measures }, (_, i): NoteEvent => ({
      id: `${id}-${i}`, start: i * 4, duration: 4, midi: pitches[i % 2], velocity: 0.6,
      ...(role === 'lead' ? { lyric: `word-${i}`, sourceRef: `source-${i}` } : {}),
    })),
  });
  project.parts = [
    make('solo', 'lead', [84, 86]),
    make('voice-s', 'harmony', [76, 77]),
    make('voice-a', 'harmony', [67, 71]),
    make('voice-t', 'harmony', [60, 62]),
    make('voice-b', 'bass', [43, 43]),
    make('vp', 'percussion', [36, 44]),
    make('guide', 'instrument', [72, 74]),
  ];
  project.chords = Array.from({ length: project.measures }, (_, i) => ({
    start: i * 4, duration: 4, symbol: i % 2 ? 'G7' : 'C/G',
    pitches: i % 2 ? [43, 47, 50, 53] : [43, 48, 52],
  }));
  project.source.arrangementSections = [
    { id: 'verse', kind: 'verse', label: 'Verse', startBar: 1, bars: 8, energy: 2, texture: 'sparse', bass: 'sustain' },
    { id: 'chorus', kind: 'chorus', label: 'Chorus', startBar: 9, bars: 8, energy: 5, texture: 'pad', bass: 'sustain' },
    { id: 'outro', kind: 'outro', label: 'Outro', startBar: 17, bars: 8, energy: 2, texture: 'pad', bass: 'sustain' },
  ];
  project.arrangement = {
    options: { preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: true, transpose: 0 },
    report: { changes: ['Original arrangement'], warnings: [], ranges: [] },
  };
  return project;
}

const SPLITS = ['voice-s2', 'voice-a2', 'voice-t2', 'voice-b2'];

describe('choir divisi', () => {
  it('adds only the requested staves and leaves every original note and setting intact', () => {
    const project = fixture();
    const original = structuredClone(project);
    const next = arrangeDivisi(project, ['T', 'S', 'T']);
    expect(next.parts.map(({ id }) => id)).toEqual([
      'solo', 'voice-s', 'voice-s2', 'voice-a', 'voice-t', 'voice-t2', 'voice-b', 'vp', 'guide',
    ]);
    expect(next.parts.filter(({ id }) => !SPLITS.includes(id))).toEqual(original.parts);
    expect(project).toEqual(original);
    expect(next.chords).toEqual(original.chords);
    expect(next.arrangement?.report.ranges.map(({ partId }) => partId)).toEqual(['voice-s2', 'voice-t2']);
    expect(validateProject(next)).toEqual([]);
    expect(arrangeDivisi(project, ['S', 'T'])).toEqual(next);
    expect(arrangeDivisi(next, ['S', 'T'])).toBe(next);
    expect(arrangeDivisi(project, [])).toBe(project);
  });

  it('voices four distinct splits within their tessituras, with harmonic support, ordering, and rests', () => {
    const project = fixture();
    const next = arrangeDivisi(project, ['S', 'A', 'T', 'B']);
    const choir = next.parts.filter(({ id }) => id.startsWith('voice-'));
    expect(choir.map(({ id }) => id)).toEqual([
      'voice-s', 'voice-s2', 'voice-a', 'voice-a2', 'voice-t', 'voice-t2', 'voice-b2', 'voice-b',
    ]);
    for (const [index, part] of choir.entries()) {
      if (!SPLITS.includes(part.id)) continue;
      const primary = choir.find(({ id }) => id === part.id.slice(0, -1))!;
      expect(part.notes.length).toBeGreaterThan(1);
      expect(part.notes.some(({ start }) => start >= 32 && start < 64)).toBe(true);
      expect(part.notes.reduce((length, note) => length + note.duration, 0)).toBeLessThan(project.measures * 2);
      for (const phrase of vocalPhrases(part.notes, next.tempo))
        expect((phrase.end - phrase.start) * 60 / next.tempo).toBeLessThanOrEqual(7);
      for (const { start, duration, midi } of part.notes) {
        expect(midi).toBeGreaterThanOrEqual(part.range![0]);
        expect(midi).toBeLessThanOrEqual(part.range![1]);
        const intersects = (event: Pick<NoteEvent, 'start' | 'duration'>) =>
          event.start < start + duration && event.start + event.duration > start;
        expect(primary.notes.filter(intersects).every((note) => note.midi! % 12 !== midi! % 12)).toBe(true);
        expect(project.chords.filter(intersects).every((chord) => chord.pitches.some((pitch) => pitch % 12 === midi! % 12))).toBe(true);
        for (const [otherIndex, other] of choir.entries()) {
          if (otherIndex === index) continue;
          for (const note of other.notes.filter(intersects)) {
            expect(otherIndex < index ? note.midi! - midi! : midi! - note.midi!).toBeGreaterThanOrEqual(2);
          }
        }
      }
    }
    expect(validateProject(next)).toEqual([]);
  });

  it('leaves unsupported passages silent and omits unsupported staves', () => {
    const project = fixture();
    project.chords = [
      { start: 32, duration: 4, symbol: 'C/G', pitches: [] },
      { start: 40, duration: 4, symbol: 'N.C.', pitches: [48, 52, 55] },
      { start: 44, duration: 4, symbol: 'G(no3,no5)', pitches: [43] },
    ];
    project.parts.find(({ id }) => id === 'voice-t')!.notes = [];
    const next = arrangeDivisi(project, ['S', 'T']);
    const splits = next.parts.filter(({ id }) => SPLITS.includes(id));
    expect(splits.map(({ id }) => id)).toEqual(['voice-s2']);
    expect(splits[0].notes.map(({ start, duration }) => [start, duration])).toEqual([[32, 4]]);
    project.chords = [];
    expect(arrangeDivisi(project, ['S', 'T'])).toBe(project);
  });

  it('keeps both new lines usable through the ABC and MusicXML notation paths', () => {
    const project = fixture();
    project.parts = project.parts.slice(0, 5);
    const next = arrangeDivisi(project, ['S', 'T']);
    const tune = abcjs.parseOnly(toAbc(next).abc)[0];
    expect((tune as unknown as { warnings?: string[] }).warnings ?? []).toEqual([]);
    const restored = fromMusicXml(toMusicXml(next));
    expect(validateProject(restored)).toEqual([]);
    for (const id of ['voice-s2', 'voice-t2']) {
      const split = next.parts.find((part) => part.id === id)!;
      const roundTrip = restored.parts.find(({ name }) => name === split.name)!;
      const fingerprint = (notes: NoteEvent[]) => notes.filter(({ midi }) => midi !== null)
        .map(({ start, duration, midi }) => [start, duration, midi]);
      expect(fingerprint(roundTrip.notes)).toEqual(fingerprint(split.notes));
    }
  });
});

it('lets S2 pick up a recurring backing rhythm during S1 rests, with space for a later written entrance', () => {
  const choir = fixture();
  choir.parts[1].notes = [];
  const guide = choir.parts.pop()!;
  const lead = choir.parts[0];
  const source = { ...choir, parts: [lead, guide], arrangement: undefined };
  const cell = (offset: number) => [67, 72, 67].map((midi, j) => ({
    id: 'riff-' + offset + '-' + j, start: offset + 2 + j * .75, duration: .25, midi, velocity: .65,
  }));
  guide.notes = cell(0);
  const options = choir.arrangement!.options;
  options.engine = 'groove';
  options.leadPartId = lead.id;
  options.sopranoRelay = true;
  const s2 = () => arrangeDivisi(choir, ['S'], source).parts.find(p => p.id === 'voice-s2');
  expect(s2()).toBeUndefined();
  guide.notes.push(...cell(8), ...cell(16));
  const result = s2()!;
  expect(result.notes.slice(0, 3).map(n => n.start)).toEqual([2, 2.75, 3.5]);
  expect(result.notes.every(n => n.duration >= .5 && [67, 72].includes(n.midi!))).toBe(true);
  expect(new Set(result.notes.map(n => n.midi)).size).toBe(2);
  expect(s2()).toEqual(result);
  choir.chords[0] = { start: 0, duration: 4, symbol: 'N.C.', pitches: [] };
  expect(s2()!.notes[0].start).toBeGreaterThanOrEqual(8);
  options.sopranoRelay = false;
  expect(s2()).toBeUndefined();
});
