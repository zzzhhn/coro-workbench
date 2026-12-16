import type { Selection } from './editor';
import type { NoteArticulation, NoteEvent, NoteOrnament, ScoreProject } from './types';

/** One mapping keeps the three written formats in agreement about each mark. */
export const NOTE_ARTICULATIONS = {
  staccato: { abc: '.', xml: 'staccato', glyph: 'scripts.staccato' },
  accent: { abc: '!accent!', xml: 'accent', glyph: 'scripts.sforzato' },
  tenuto: { abc: '!tenuto!', xml: 'tenuto', glyph: 'scripts.tenuto' },
  marcato: { abc: '!umarcato!', xml: 'strong-accent', glyph: 'scripts.umarcato' },
} as const satisfies Record<NoteArticulation, NoteMark>;

export const NOTE_ORNAMENTS = {
  trill: { abc: '!trill!', xml: 'trill-mark', glyph: 'scripts.trill' },
  'upper-mordent': { abc: '!uppermordent!', xml: 'inverted-mordent', glyph: 'scripts.prall' },
  'lower-mordent': { abc: '!lowermordent!', xml: 'mordent', glyph: 'scripts.mordent' },
  turn: { abc: '!turn!', xml: 'turn', glyph: 'scripts.turn' },
  'inverted-turn': { abc: '!invertedturn!', xml: 'inverted-turn', glyph: 'scripts.turn' },
} as const satisfies Record<NoteOrnament, NoteMark>;

interface NoteMark {
  abc: string;
  xml: string;
  glyph: string;
}

function setNoteMark<K extends 'articulation' | 'ornament'>(
  project: ScoreProject,
  selection: Selection,
  field: K,
  value: NoteEvent[K],
): ScoreProject {
  const partIndex = project.parts.findIndex(part => part.id === selection.partId);
  const part = project.parts[partIndex];
  const noteIndex = part?.notes.findIndex(note => note.id === selection.noteId) ?? -1;
  const note = part?.notes[noteIndex];
  if (!note || note[field] === value) return project;
  if (value !== undefined && (note.midi === null || (field === 'ornament' && part.role === 'percussion'))) return project;
  const next = { ...note };
  if (value === undefined) delete next[field];
  else next[field] = value;
  const notes = part.notes.slice();
  notes[noteIndex] = next;
  const parts = project.parts.slice();
  parts[partIndex] = { ...part, notes };
  return { ...project, parts, updatedAt: new Date().toISOString() };
}

export function setNoteArticulation(project: ScoreProject, selection: Selection, articulation?: NoteArticulation): ScoreProject {
  if (articulation !== undefined && !Object.hasOwn(NOTE_ARTICULATIONS, articulation)) throw new Error('不支持的演奏法。');
  return setNoteMark(project, selection, 'articulation', articulation);
}

export function setNoteOrnament(project: ScoreProject, selection: Selection, ornament?: NoteOrnament): ScoreProject {
  if (ornament !== undefined && !Object.hasOwn(NOTE_ORNAMENTS, ornament)) throw new Error('不支持的装饰音。');
  return setNoteMark(project, selection, 'ornament', ornament);
}
