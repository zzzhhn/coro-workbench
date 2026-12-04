import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { fromMusicXml, toAbc, toMusicXml } from '../src/lib/music';
import { performanceNotes } from '../src/lib/performance';
import { setWheelArpeggio, toggleNoteFermata } from '../src/lib/scoreWheelEdits';
import type { NoteEvent } from '../src/lib/types';

function note(id: string, midi: number, extra: Partial<NoteEvent> = {}): NoteEvent {
  return { id, midi, start: 0, duration: 1, velocity: .8, staff: 1, voice: '1', ...extra };
}

it('a fermata on a printed empty rest materializes once and survives a score exchange', () => {
  const project = createBlankProject();
  const part = project.parts[0];
  const target = { partId: part.id, noteId: 'visible-rest', writtenRest: { start: 0, duration: 4, clef: part.clef } };
  const edited = toggleNoteFermata(project, target);
  expect(part.notes).toHaveLength(0);
  expect(edited.project.parts[0].notes).toHaveLength(1);
  expect(edited.project.parts[0].notes[0]).toMatchObject({ fermata: true, start: 0, midi: null, duration: 4 });
  expect(toAbc(edited.project).abc).toContain('!fermata!');
  const xml = toMusicXml(edited.project);
  expect(xml.match(/<fermata\/>/g)).toHaveLength(1);
  expect(fromMusicXml(xml).parts[0].notes[0]).toMatchObject({ fermata: true, start: 0, midi: null });
  expect(toggleNoteFermata(edited.project, edited.selection!).project.parts[0].notes[0].fermata).toBeUndefined();
});

it('a newly rolled voice is independent of an existing roll on the same beat', () => {
  const project = createBlankProject();
  const part = project.parts[0];
  const existing = { arpeggio: true, arpeggioNumber: 1, arpeggioOffset: .1, voice: '2' };
  part.notes = [note('a', 60), note('b', 64), note('c', 67, existing), note('d', 74, { ...existing, staff: 2 })];
  const target = { partId: part.id, noteId: 'a' };
  const edited = setWheelArpeggio(project, target, 'down');
  const notes = edited.parts[0].notes;
  expect(notes.slice(0, 2).map(n => [n.arpeggioDirection, n.arpeggioNumber])).toEqual([['down', 2], ['down', 2]]);
  expect(notes[2]).toBe(part.notes[2]);
  const attacks = performanceNotes(edited.parts[0], edited.tempo);
  expect(attacks.find(n => n.id === 'b')!.start).toBeLessThan(attacks.find(n => n.id === 'a')!.start);
  const removed = setWheelArpeggio(edited, target);
  expect(removed.parts[0].notes).toEqual(part.notes);
  const flipped = setWheelArpeggio(edited, { partId: part.id, noteId: 'd' }, 'up');
  expect(flipped.parts[0].notes.slice(2).map(n => [n.arpeggioDirection, n.arpeggioOffset])).toEqual([['up', undefined], ['up', undefined]]);
});
