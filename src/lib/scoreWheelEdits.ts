import type { Selection } from './editor';
import { sameNoteLane } from './noteConnections';
import { setNoteEntryValue, type DurationChange } from './noteInput';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

/** Existing numbered rolls can span staves. A newly written roll belongs to one voice. */
export function wheelChord(part: ScorePart, note?: NoteEvent): NoteEvent[] {
  if (!note || note.midi === null || part.role === 'percussion') return [];
  const members = part.notes.filter(other => other.midi !== null && other.start === note.start &&
    (note.arpeggio
      ? other.arpeggio && (other.arpeggioNumber ?? 1) === (note.arpeggioNumber ?? 1)
      : !other.arpeggio && sameNoteLane(note, other)));
  return note.arpeggio || new Set(members.map(member => member.midi)).size >= 2 ? members : [];
}

export function setWheelArpeggio(project: ScoreProject, selection: Selection, direction?: 'up' | 'down'): ScoreProject {
  const part = project.parts.find(item => item.id === selection.partId);
  const note = part?.notes.find(item => item.id === selection.noteId);
  if (!part || !note) return project;
  const members = new Set(wheelChord(part, note));
  if (!members.size || (!direction && !note.arpeggio) || (direction && note.arpeggio && note.arpeggioDirection === direction)) return project;
  let number = note.arpeggioNumber;
  if (direction && !note.arpeggio) {
    const assigned = new Set(part.notes.filter(item => item.start === note.start && item.arpeggio).map(item => item.arpeggioNumber ?? 1));
    number = Array.from({ length: 16 }, (_, index) => index + 1).find(value => !assigned.has(value));
    if (!number) throw new Error('这一拍已用完 MusicXML 支持的 16 个琶音编号。');
  }
  const notes = part.notes.map(item => {
    if (!members.has(item)) return item;
    const edited = { ...item };
    delete edited.arpeggioOffset;
    if (direction) {
      edited.arpeggio = true;
      edited.arpeggioDirection = direction;
      if (number !== undefined) edited.arpeggioNumber = number;
    } else {
      delete edited.arpeggio;
      delete edited.arpeggioDirection;
      delete edited.arpeggioNumber;
      delete edited.arpeggioAttackDuration;
    }
    return edited;
  });
  return { ...project, updatedAt: new Date().toISOString(), parts: project.parts.map(item => item === part ? { ...part, notes } : item) };
}

export function toggleNoteFermata(project: ScoreProject, selection: Selection): DurationChange {
  const change = selection.writtenRest
    ? setNoteEntryValue(project, selection, selection.writtenRest.duration, true)
    : { project, overlaps: 0 };
  const target = change.selection ?? selection;
  const part = change.project.parts.find(item => item.id === target.partId);
  const note = part?.notes.find(item => item.id === target.noteId);
  if (!part || !note) return change;
  const edited = { ...note };
  if (note.fermata) delete edited.fermata;
  else edited.fermata = true;
  const notes = part.notes.map(item => item === note ? edited : item);
  return { ...change, project: { ...change.project, updatedAt: new Date().toISOString(),
    parts: change.project.parts.map(item => item === part ? { ...part, notes } : item) } };
}
