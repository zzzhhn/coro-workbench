import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { deleteNote, duplicateMeasure, modifyNote } from '../src/lib/editor';
import { clearRange, copyRange, pasteClip, setVoice } from '../src/lib/rangeEdit';
import { insertMeasures, deleteMeasures } from '../src/lib/measures';
import { performanceNotes } from '../src/lib/performance';
import { toAbc, toMusicXml, validateProject } from '../src/lib/music';
import type { NoteEvent, StaffSymbol } from '../src/lib/types';

const n = (id: string, start: number, extra: Partial<NoteEvent> = {}): NoteEvent =>
  ({ id, midi: 60, start, duration: 1, velocity: .75, ...extra });
const fixture = () => {
  const p = createBlankProject();
  p.measures = 5;
  p.parts[0].notes = [n('a', 0, { tieTo: 'b' }), n('b', 1, { slurTo: 'c' }), n('c', 2, { slurTo: 'outside' }), n('outside', 5)];
  p.parts[0].symbols = [{ tool: 'dynamic-p', beat: 0, staff: 1 }, { tool: 'crescendo', beat: .5, endBeat: 6, staff: 1 }];
  return p;
};
const within = (marks: StaffSymbol[], start: number, end: number) => marks.filter(m => m.endBeat === undefined
  ? m.beat >= start && m.beat < end : m.beat < end && m.endBeat > start);

describe('editing owns copied symbols and note connections', () => {
  it('copies only local connections and remaps both endpoints on every repeated paste', () => {
    const original = fixture();
    const before = structuredClone(original);
    const clip = copyRange(original, { partIds: [original.parts[0].id], startBar: 1, endBar: 1 });
    expect(clip.parts[0].notes[2].slurTo).toBeUndefined();
    const first = pasteClip(original, clip, original.parts[0].id, 3, 'overwrite').project;
    const second = pasteClip(first, clip, original.parts[0].id, 4, 'overwrite').project;
    for (const start of [8, 12]) {
      const copies = second.parts[0].notes.filter(note => note.start >= start && note.start < start + 4);
      expect(copies.map(note => note.start)).toEqual([start, start + 1, start + 2]);
      expect(copies[0].tieTo).toBe(copies[1].id);
      expect(copies[1].slurTo).toBe(copies[2].id);
      expect(copies[2].slurTo).toBeUndefined();
      expect(copies.every(note => !before.parts[0].notes.some(old => old.id === note.id))).toBe(true);
      const audible = performanceNotes(second.parts[0], second.tempo).filter(note => note.start >= start && note.start < start + 4);
      expect(audible).toHaveLength(2);
      expect(audible[0].duration).toBe(2);
    }
    expect(original).toEqual(before);
    expect(clip.parts[0].notes.map(note => note.id)).toEqual(['a', 'b', 'c']);
    expect(validateProject(second)).toEqual([]);
  });

  it('copies and clips symbols and pedal data, replacing all target marks in the overwrite window', () => {
    const source = fixture();
    source.parts[0].pedals = [{ start: .25, end: 6 }];
    source.parts[0].pedalSustain = [{ start: .5, end: 5 }];
    source.parts[0].symbols!.push({ tool: 'text', beat: 9, staff: 1, text: 'old' },
      { tool: 'octave-8va', beat: 7, endBeat: 14, staff: 1 });
    const clip = copyRange(source, { partIds: [source.parts[0].id], startBar: 1, endBar: 1 });
    expect(clip.parts[0].symbols).toEqual([{ tool: 'dynamic-p', beat: 0, staff: 1 }, { tool: 'crescendo', beat: .5, endBeat: 4, staff: 1 }]);
    const next = pasteClip(source, clip, source.parts[0].id, 3, 'overwrite').project;
    expect(within(next.parts[0].symbols!, 8, 12)).toEqual([
      { tool: 'dynamic-p', beat: 8, staff: 1 }, { tool: 'crescendo', beat: 8.5, endBeat: 12, staff: 1 },
    ]);
    expect(next.parts[0].pedals).toContainEqual({ start: 8.25, end: 12 });
    expect(next.parts[0].pedalSustain).toContainEqual({ start: 8.5, end: 12 });
    expect(next.parts[0].symbols!.some(m => m.text === 'old')).toBe(false);
    expect(() => toMusicXml(next)).not.toThrow();
  });

  it('clear and cut remove incoming connections and split crossing lines around the erased bars', () => {
    const original = fixture();
    original.parts[0].notes.push(n('later', 9, { slurTo: 'outside' }));
    original.parts[0].symbols = [{ tool: 'text', beat: 5, staff: 1, text: 'delete me' },
      { tool: 'pedal-bracket', beat: 2, endBeat: 10, staff: 1 }];
    const cleared = clearRange(original, { partIds: [original.parts[0].id], startBar: 2, endBar: 2 });
    expect(cleared.parts[0].notes.find(note => note.id === 'c')!.slurTo).toBeUndefined();
    expect(within(cleared.parts[0].symbols!, 4, 8)).toEqual([]);
    expect(cleared.parts[0].symbols).toEqual([
      { tool: 'pedal-bracket', beat: 2, endBeat: 4, staff: 1 }, { tool: 'pedal-bracket', beat: 8, endBeat: 10, staff: 1 },
    ]);
    expect(original.parts[0].notes.find(note => note.id === 'c')!.slurTo).toBe('outside');
  });

  it('duplicateMeasure owns copied IDs and copies each expression region once', () => {
    const original = fixture();
    original.parts[0].pedals = [{ start: 0, end: 6 }];
    const next = duplicateMeasure(original, 1);
    const copies = next.parts[0].notes.filter(note => note.start >= 4 && note.start < 8);
    expect(copies[0].tieTo).toBe(copies[1].id);
    expect(copies[1].slurTo).toBe(copies[2].id);
    expect(copies[2].slurTo).toBeUndefined();
    expect(next.parts[0].notes.find(note => note.id === 'c')!.slurTo).toBe('outside');
    expect(next.parts[0].notes.find(note => note.id === 'outside')!.start).toBe(9);
    expect(within(next.parts[0].symbols!, 4, 8)).toEqual([
      { tool: 'dynamic-p', beat: 4, staff: 1 }, { tool: 'crescendo', beat: 4.5, endBeat: 8, staff: 1 },
    ]);
    expect(next.parts[0].pedals).toEqual([{ start: 0, end: 4 }, { start: 4, end: 8 }, { start: 8, end: 10 }]);
    expect(validateProject(next)).toEqual([]);
  });

  it('insertion paste shifts every part, symbols and pedals while avoiding duplicate carried expression', () => {
    const original = fixture();
    original.parts[0].pedals = [{ start: 0, end: 8 }];
    original.parts.push({ ...structuredClone(original.parts[0]), id: 'other', notes: [n('other-note', 5)],
      symbols: [{ tool: 'text', beat: 5, staff: 1, text: 'move' }], pedals: [{ start: 5, end: 8 }] });
    const clip = copyRange(original, { partIds: [original.parts[0].id], startBar: 1, endBar: 1 });
    const next = pasteClip(original, clip, original.parts[0].id, 2, 'insert').project;
    expect(within(next.parts[0].symbols!, 4, 8)).toEqual([
      { tool: 'dynamic-p', beat: 4, staff: 1 }, { tool: 'crescendo', beat: 4.5, endBeat: 8, staff: 1 },
    ]);
    expect(next.parts[1].notes[0].start).toBe(9);
    expect(next.parts[1].symbols![0].beat).toBe(9);
    expect(next.parts[1].pedals).toEqual([{ start: 9, end: 12 }]);
    expect(validateProject(next)).toEqual([]);
  });

  it('moves a split sustained note connection onto its later tail rather than the shortened head', () => {
    const original = fixture();
    original.parts[0].notes = [n('held', 7, { duration: 3, tieTo: 'target', slurTo: 'target' }), n('target', 10)];
    const next = duplicateMeasure(original, 2);
    const head = next.parts[0].notes.find(note => note.id === 'held')!;
    const copy = next.parts[0].notes.find(note => note.start === 11)!;
    const tail = next.parts[0].notes.find(note => note.start === 12)!;
    expect(head.tieTo).toBeUndefined();
    expect(head.slurTo).toBe('target');
    expect(copy.tieTo).toBeUndefined();
    expect(copy.slurTo).toBeUndefined();
    expect(tail.tieTo).toBe('target');
    expect(tail.slurTo).toBeUndefined();
    expect(next.parts[0].notes.find(note => note.id === 'target')!.start).toBe(14);
  });

  it('gives a copied tuplet its own group IDs alongside copied connection IDs', () => {
    const original = fixture();
    original.parts[0].notes = [0, 1, 2].map(index => n(`tuplet-${index}`, index / 3, { duration: 1 / 3,
      sourceTuplet: { group: 'tuplet-0', index, count: 3, actual: 3, normal: 2, type: 'eighth', dots: 0 } }));
    const clip = copyRange(original, { partIds: [original.parts[0].id], startBar: 1, endBar: 1 });
    const next = pasteClip(original, clip, original.parts[0].id, 3, 'overwrite').project;
    const copies = next.parts[0].notes.filter(note => note.start >= 8);
    expect(copies.map(note => note.sourceTuplet!.group)).toEqual(Array(3).fill(copies[0].id));
    expect(copies[0].sourceTuplet!.group).not.toBe('tuplet-0');
    expect(original.parts[0].notes[0].sourceTuplet!.group).toBe('tuplet-0');
  });

  it('pastes grand-staff symbols onto the same valid target staff as the copied notes', () => {
    const original = fixture();
    original.parts[0].staves = [{ number: 1, clef: 'treble' }, { number: 2, clef: 'bass' }];
    original.parts[0].notes.forEach(note => { note.staff = 2; note.voice = '5'; });
    original.parts[0].symbols!.forEach(mark => { mark.staff = 2; });
    original.parts.push({ ...structuredClone(original.parts[0]), id: 'single', staves: undefined, notes: [], symbols: [] });
    const clip = copyRange(original, { partIds: [original.parts[0].id], startBar: 1, endBar: 1 });
    const next = pasteClip(original, clip, 'single', 2, 'overwrite').project;
    expect(next.parts[1].notes.every(note => note.staff === undefined && note.voice === '1')).toBe(true);
    expect(next.parts[1].symbols!.every(mark => mark.staff === 1)).toBe(true);
    expect(next.parts[1].notes[0].tieTo).toBe(next.parts[1].notes[1].id);
    expect(validateProject(next)).toEqual([]);
  });

  it('deleting a note or its whole bar drops incoming references without touching other parts', () => {
    const original = fixture();
    original.parts.push({ ...structuredClone(original.parts[0]), id: 'other' });
    const next = deleteNote(original, { partId: original.parts[0].id, noteId: 'b' });
    expect(next.parts[0].notes[0].tieTo).toBeUndefined();
    expect(next.parts[1].notes[0].tieTo).toBe('b');
    const deleted = deleteMeasures(next, 2).project;
    expect(deleted.parts[0].notes.find(note => note.id === 'c')!.slurTo).toBeUndefined();
    expect(() => toAbc(deleted)).not.toThrow();
  });

  it('keeps surviving references on whole-bar shifts but removes ties opened by an inserted gap', () => {
    const original = fixture();
    original.parts[0].notes = [n('a', 3, { tieTo: 'b', slurTo: 'c' }), n('b', 4, { slurTo: 'c' }), n('c', 5)];
    const next = insertMeasures(original, 2).project;
    expect(next.parts[0].notes[0].tieTo).toBeUndefined();
    expect(next.parts[0].notes[0].slurTo).toBe('c');
    expect(next.parts[0].notes[1].slurTo).toBe('c');
    expect(next.parts[0].notes.map(note => note.start)).toEqual([3, 8, 9]);
    const moved = modifyNote(original, { partId: original.parts[0].id, noteId: 'b' }, { start: 6 });
    expect(moved.parts[0].notes[0].tieTo).toBeUndefined();
    const changedVoice = setVoice(original, [{ partId: original.parts[0].id, noteId: 'b' }], 2);
    expect(changedVoice.parts[0].notes[0].tieTo).toBeUndefined();
  });
});
