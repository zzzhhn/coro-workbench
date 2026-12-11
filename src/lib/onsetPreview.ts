import { leadOwnershipForPart } from './leadOwnership';
import { isRecognizedLeadEvent } from './leadEventIdentity';
import { separatorConflictClips } from './leadPhraseReview';
import { noteConnections } from './noteConnections';
import { scoreClock } from './scoreClock';
import type { LeadOnsetGesture, NoteEvent, ScorePart, ScoreProject } from './types';

export type OnsetPreviewClip = {
  note: NoteEvent & { midi: number };
  gesture: LeadOnsetGesture;
  from: number;
  to: number;
};

function legacyTargetPitches(source: ScoreProject) {
  const anchors = source.source.analysis?.leadEventAnchors;
  if (anchors?.version !== 'lead-event-anchors-1' || anchors.partId !== 'game-vocals' ||
      !/^[a-f0-9]{64}$/.test(anchors.uploadSha256) || !Array.isArray(anchors.notes) || anchors.notes.length > 100_000) return;
  const pitches = new Map<string, number>();
  for (const anchor of anchors.notes) {
    if (!anchor || typeof anchor.noteId !== 'string' || !anchor.noteId || pitches.has(anchor.noteId) ||
        !Number.isInteger(anchor.midi) || anchor.midi < 0 || anchor.midi > 127 ||
        !Number.isSafeInteger(anchor.startMs) || !Number.isSafeInteger(anchor.endMs) ||
        anchor.startMs < 0 || anchor.endMs <= anchor.startMs || anchor.endMs > 86_400_000) return;
    pitches.set(anchor.noteId, anchor.midi);
  }
  return pitches;
}

export function selectOnsetPreview(source: ScoreProject): { part: ScorePart; clips: OnsetPreviewClip[] } | undefined {
  const data = source.source.analysis?.leadOnsetPreview;
  if (source.source.kind !== 'audio' || data?.version !== 'lead-onset-preview-1' ||
      data.partId !== 'game-vocals' || !Array.isArray(data.gestures) || data.gestures.length > 1024) return;
  const part = source.parts.find(candidate => candidate.id === data.partId && candidate.role === 'lead');
  if (!part) return;
  const ownership = leadOwnershipForPart(source, part.id);
  const notes = ownership?.eligibleNotes ?? part.notes;
  const notesById = new Map(notes.map(note => [note.id, note]));
  const disputed = new Set(ownership?.noteIds);
  const disputedRanges: Array<{ startBeat: number; endBeat: number }> = [...(ownership?.intervals ?? []), ...separatorConflictClips(source)];
  const identity = source.source.analysis?.leadIdentityDisputes;
  if (identity?.version === 'lead-identity-disputes-1' && identity.partId === part.id &&
      Array.isArray(identity.intervals)) {
    for (const interval of identity.intervals) {
      if (Array.isArray(interval?.noteIds)) for (const id of interval.noteIds) disputed.add(id);
      if (Number.isFinite(interval?.startBeat) && Number.isFinite(interval.endBeat)) {
        disputedRanges.push(interval);
      }
    }
  }
  const continuations = new Set(noteConnections(notes, 'tieTo').map(connection => connection.to.id));
  const known = new Set<string>();
  const clips: OnsetPreviewClip[] = [];
  const total = source.measures * source.timeSignature[0] * 4 / source.timeSignature[1];
  const clock = scoreClock(source);
  const originalTempo = source.originalAudio?.tempo ?? source.tempo;
  const offset = source.originalAudio?.offsetSeconds ?? source.source.analysis?.rhythm?.offsetSeconds ?? 0;
  const unknown = source.source.analysis?.uncertaintyIntervals ?? [];
  const legacyTargets = data.gestures.some(g => g && g.targetMidi === undefined) ? legacyTargetPitches(source) : undefined;
  for (const gesture of data.gestures) {
    if (!gesture || typeof gesture.noteId !== 'string' || known.has(gesture.noteId) || disputed.has(gesture.noteId)) continue;
    const note = notesById.get(gesture.noteId);
    const targetMidi = gesture.targetMidi === undefined ? legacyTargets?.get(gesture.noteId) : gesture.targetMidi;
    if (!note || note.midi === null || note.midi !== targetMidi || note.velocity <= 0 || !isRecognizedLeadEvent(note) ||
        note.graceBefore?.length || note.ornament || note.articulation || note.fermata || note.tieTo || continuations.has(note.id) ||
        !Number.isFinite(gesture.startBeat) || !Number.isFinite(gesture.durationBeats) ||
        Math.abs(note.start - gesture.startBeat) > 1e-6 || Math.abs(note.duration - gesture.durationBeats) > 1e-6 ||
        !validPoints(gesture, note.duration * 60 / originalTempo)) continue;
    const end = note.start + note.duration;
    if (disputedRanges.some(range => range.startBeat < end - 1e-6 && range.endBeat > note.start + 1e-6) ||
        unknown.some(range => range && (range.partId === part.id || range.partId === 'vocals') &&
          range.startSeconds < offset + end * 60 / originalTempo - 1e-6 &&
          range.endSeconds > offset + note.start * 60 / originalTempo + 1e-6)) continue;
    const from = Math.max(0, note.start - 2);
    const endOfContext = Math.min(total, note.start + note.duration + 2);
    const to = Math.min(endOfContext, clock.beat(clock.seconds(note.start) + 5));
    if (to <= from) continue;
    known.add(note.id);
    clips.push({ note: { ...note, midi: note.midi }, gesture, from, to });
  }
  if (!clips.length) return;
  return {
    part: { ...part, notes, muted: false, solo: false, pan: 0 },
    clips: clips.sort((a, b) => a.note.start - b.note.start),
  };
}

function validPoints(gesture: LeadOnsetGesture, noteSeconds: number) {
  if (gesture.direction !== 'up' && gesture.direction !== 'down') return false;
  const points = gesture.points;
  if (!Array.isArray(points) || points.length < 3 || points.length > 128) return false;
  let previous = -Infinity;
  for (const point of points) {
    if (!point || !Number.isFinite(point.seconds) || !Number.isFinite(point.cents) ||
        point.seconds < 0 || point.seconds <= previous || point.seconds >= noteSeconds ||
        point.seconds > .75 || Math.abs(point.cents) > 400) return false;
    previous = point.seconds;
  }
  const first = points[0];
  const last = points[points.length - 1];
  return first.seconds <= .035 && Math.abs(last.cents) <= 65 &&
    (gesture.direction === 'up' ? last.cents - first.cents : first.cents - last.cents) >= 35;
}

/** The sampler keeps the written note and releases its onset envelope at the written pitch. */
export function onsetPreviewEnvelope(gesture: LeadOnsetGesture, recordedDuration: number, scheduledDuration: number) {
  const stretch = scheduledDuration / recordedDuration;
  const points = gesture.points.map(({ seconds, cents }) => ({ seconds: seconds * stretch, cents }));
  const last = points[points.length - 1];
  if (last.cents !== 0) {
    points.push({ seconds: Math.min(scheduledDuration, last.seconds + .015), cents: 0 });
  }
  return points;
}
