import type { NoteEvent } from './types';

export interface NoteConnection { from: NoteEvent; to: NoteEvent }
const EPSILON = 0.00001;
export const sameNoteLane = (a: NoteEvent, b: NoteEvent): boolean =>
  (a.staff ?? 1) === (b.staff ?? 1) && (a.voice ?? '1') === (b.voice ?? '1');

export function canConnectTie(from: NoteEvent, to: NoteEvent): boolean {
  return from.midi !== null && from.midi === to.midi && from.vocalDelivery === to.vocalDelivery && sameNoteLane(from, to)
    && from.velocity > 0 && to.velocity > 0 && to.start > from.start + EPSILON
    && Math.abs(from.start + from.duration - to.start) <= EPSILON;
}

/** Resolve against the current part every time. Stale IDs never suppress an attack. */
export function noteConnections(notes: readonly NoteEvent[], kind: 'slurTo' | 'tieTo'): NoteConnection[] {
  const byId = new Map(notes.map(note => [note.id, note]));
  const candidates: NoteConnection[] = [];
  for (const from of notes) {
    const to = byId.get(from[kind] ?? '');
    if (!to || from.midi === null || to.midi === null || to.start <= from.start + EPSILON) continue;
    if (kind === 'tieTo' && !canConnectTie(from, to)) continue;
    candidates.push({ from, to });
  }
  // A corrupt many-to-one tie must not silence either of its source attacks.
  if (kind === 'slurTo') return candidates;
  const incoming = new Map<string, number>();
  candidates.forEach(({ to }) => incoming.set(to.id, (incoming.get(to.id) ?? 0) + 1));
  return candidates.filter(({ to }) => incoming.get(to.id) === 1);
}

/** Relink only exact copied endpoints, after part IDs, register and breath gaps are final. */
export function relinkCopiedMelody(
  source: readonly NoteEvent[], output: NoteEvent[], sourceIdByCopy: ReadonlyMap<string, string>,
): void {
  if (!source.some(n => n.tieTo || n.slurTo)) return;
  const originals = new Map(source.map(n => [n.id, n]));
  const exact = new Map<string, NoteEvent | undefined>();
  for (const n of output) {
    delete n.tieTo;
    delete n.slurTo;
    const id = sourceIdByCopy.get(n.id);
    if (id === undefined) continue;
    const original = originals.get(id);
    const intact = original && n.midi !== null && n.velocity > 0 &&
      Math.abs(n.start - original.start) < EPSILON && Math.abs(n.duration - original.duration) < EPSILON;
    exact.set(id, intact && !exact.has(id) ? n : undefined);
  }
  for (const kind of ['slurTo', 'tieTo'] as const) {
    for (const { from, to } of noteConnections(source, kind)) {
      const a = exact.get(from.id), b = exact.get(to.id);
      if (!a || !b || !sameNoteLane(from,to) || !sameNoteLane(a,b) || a.start >= b.start ||
          a.midi! - from.midi! !== b.midi! - to.midi! || (kind === 'tieTo' && !canConnectTie(a,b))) continue;
      a[kind] = b.id;
    }
  }
}

/** Collapse valid same-pitch chains only for sound; notation retains every event. */
export function tiedPerformanceNotes(notes: NoteEvent[]): NoteEvent[] {
  // An explicit ornament on a continuation creates fresh attacks at that
  // point. The written tie remains attached to its original endpoints.
  const connections = noteConnections(notes, 'tieTo').filter(({ to }) => !to.ornament && !to.graceBefore?.length);
  if (!connections.length) return notes;
  const next = new Map(connections.map(({ from, to }) => [from.id, to]));
  const continuations = new Set(connections.map(({ to }) => to.id));
  return notes.filter(note => !continuations.has(note.id)).map(note => {
    let last = note;
    while (next.has(last.id)) last = next.get(last.id)!;
    return last === note ? note : { ...note, duration: last.start + last.duration - note.start,
      ...(note.arpeggio ? { arpeggioAttackDuration: note.arpeggioAttackDuration ?? note.duration } : {}) };
  });
}
