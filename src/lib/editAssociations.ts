import { noteConnections } from './noteConnections';
import type { NoteEvent, StaffSymbol } from './types';

const EPS = 1e-6;
const round = (beat: number) => Math.round(beat * 960) / 960;

/** Run on the edited copies, never on the source project or clipboard. */
export function pruneNoteConnections(notes: NoteEvent[]): void {
  for (const field of ['tieTo', 'slurTo'] as const) {
    const valid = new Set(noteConnections(notes, field).map(({ from }) => from.id));
    for (const note of notes) if (note[field] !== undefined && !valid.has(note.id)) delete note[field];
  }
}

/** IDs are assigned as a batch so a copied connection can only reach its own copy. */
export function copyNoteAssociations(source: NoteEvent[], copy: (note: NoteEvent) => NoteEvent): NoteEvent[] {
  const notes = source.map(copy);
  const ids = new Map(source.map((note, index) => [note.id, notes[index].id]));
  const groups = new Map<string, string>();
  notes.forEach((note, index) => {
    for (const field of ['tieTo', 'slurTo'] as const) {
      const target = source[index][field];
      if (target && ids.has(target)) note[field] = ids.get(target)!;
      else delete note[field];
    }
    if (note.sourceTuplet) {
      const group = note.sourceTuplet.group;
      if (!groups.has(group)) groups.set(group, ids.get(group) ?? note.id);
      note.sourceTuplet = { ...note.sourceTuplet, group: groups.get(group)! };
    }
  });
  pruneNoteConnections(notes);
  return notes;
}

export function copyStaffSymbols(symbols: StaffSymbol[] | undefined, start: number, end: number, offset = -start): StaffSymbol[] | undefined {
  return symbols?.flatMap(mark => {
    if (mark.endBeat === undefined)
      return mark.beat >= start - EPS && mark.beat < end - EPS ? [{ ...structuredClone(mark), beat: round(mark.beat + offset) }] : [];
    const beat = Math.max(mark.beat, start), endBeat = Math.min(mark.endBeat, end);
    return endBeat > beat + EPS ? [{ ...structuredClone(mark), beat: round(beat + offset), endBeat: round(endBeat + offset) }] : [];
  });
}

/** Erase only the selected time window. A crossing line is broken around it,
 * leaving no invisible expression active in overwritten material. */
export function clearStaffSymbols(symbols: StaffSymbol[] | undefined, start: number, end: number): StaffSymbol[] | undefined {
  return symbols?.flatMap(mark => {
    if (mark.endBeat === undefined) return mark.beat >= start - EPS && mark.beat < end - EPS ? [] : [mark];
    if (mark.endBeat <= start + EPS || mark.beat >= end - EPS) return [mark];
    const pieces: StaffSymbol[] = [];
    if (mark.beat < start - EPS) pieces.push({ ...mark, endBeat: start });
    if (mark.endBeat > end + EPS) pieces.push({ ...mark, beat: end });
    return pieces;
  });
}

export function insertStaffSymbols(symbols: StaffSymbol[] | undefined, at: number, length: number): StaffSymbol[] | undefined {
  return symbols?.map(mark => ({ ...mark, beat: mark.beat >= at - EPS ? round(mark.beat + length) : mark.beat,
    ...(mark.endBeat !== undefined ? { endBeat: mark.endBeat > at + EPS ? round(mark.endBeat + length) : mark.endBeat } : {}) }));
}

export function copyPedalSpans(spans: Array<{ start: number; end: number }> | undefined, start: number, end: number, offset = -start) {
  return spans?.flatMap(span => {
    const from = Math.max(start, span.start), to = Math.min(end, span.end);
    return to > from + EPS ? [{ start: round(from + offset), end: round(to + offset) }] : [];
  });
}

export function clearPedalSpans(spans: Array<{ start: number; end: number }> | undefined, start: number, end: number) {
  return spans?.flatMap(span => {
    if (span.end <= start + EPS || span.start >= end - EPS) return [span];
    return [...(span.start < start - EPS ? [{ start: span.start, end: start }] : []),
      ...(span.end > end + EPS ? [{ start: end, end: span.end }] : [])];
  });
}

export function insertPedalSpans(spans: Array<{ start: number; end: number }> | undefined, at: number, length: number) {
  return spans?.map(span => ({ start: span.start >= at - EPS ? round(span.start + length) : span.start,
    end: span.end > at + EPS ? round(span.end + length) : span.end }));
}
