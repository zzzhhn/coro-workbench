import type { NoteEvent, ScoreProject } from './types';

export function validRetainedLeadEvent(ref: unknown): ref is NonNullable<NoteEvent['retainedLeadEvent']> {
  if (!ref || typeof ref !== 'object') return false;
  const r = ref as NonNullable<NoteEvent['retainedLeadEvent']>;
  return typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 1000 &&
    Number.isInteger(r.midi) && r.midi >= 0 && r.midi <= 127 &&
    Number.isFinite(r.start) && r.start >= 0 && Number.isFinite(r.duration) && r.duration > 0;
}

export function isRecognizedLeadEvent(note: NoteEvent): boolean {
  if (note.origin === 'transcribed') return true;
  const r = note.retainedLeadEvent;
  return note.origin === 'manual' && validRetainedLeadEvent(r) && r.id === note.id &&
    r.midi === note.midi && r.start === note.start && r.duration === note.duration;
}

/** Preserve only a known identity. Never infer it later from a manual note's pitch or location. */
export function markLeadAwareEdit(project: ScoreProject, partId: string, before: NoteEvent, after: NoteEvent, sameAttack: boolean): void {
  const retain = sameAttack && before.id === after.id && after.midi === before.midi &&
    partId === 'game-vocals' && project.source.kind === 'audio' && isRecognizedLeadEvent(before);
  after.origin = 'manual';
  if (retain && after.midi !== null) after.retainedLeadEvent = { id: after.id, midi: after.midi, start: after.start, duration: after.duration };
  else delete after.retainedLeadEvent;
}
