import { beatsPerBar } from './music';
import { separatorConflictClips } from './leadPhraseReview';
import type { ScorePart, ScoreProject } from './types';

const EPS = 1e-6;
const intersects = (lo: number, hi: number, start: number, end: number) => lo < end - EPS && hi > start + EPS;

export function vocalRhythmEditAllowed(
  project: ScoreProject,
  part: ScorePart,
  lo: number,
  hi: number,
  ids: string[],
  staff: number,
) {
  // Do not move an attack across a performance instruction, including the release of a sustain pedal.
  const bar = beatsPerBar(project);
  if (
    project.arrangement?.locks?.some((p) => intersects(lo, hi, (p.first - 1) * bar, p.last * bar)) ||
    [part.pedals, part.pedalSustain].some((spans) =>
      spans?.some((p) => intersects(lo, hi, p.start, p.end)),
    ) ||
    part.symbols?.some(
      (s) =>
        (s.staff ?? 1) === staff &&
        (intersects(lo, hi, s.beat, s.endBeat ?? s.beat) || (s.beat >= lo - EPS && s.beat < hi - EPS)),
    )
  )
    return false;
  if (part.role !== 'lead' && part.id !== 'game-vocals') return true;
  const analysis = project.source.analysis;
  for (const flag of [analysis?.leadOwnership, analysis?.leadIdentityDisputes]) {
    if (
      flag?.partId === part.id &&
      flag.intervals.some(
        (s) => ids.some((id) => s.noteIds.includes(id)) || intersects(lo, hi, s.startBeat, s.endBeat),
      )
    )
      return false;
  }
  if (separatorConflictClips(project).some((c) => intersects(lo, hi, c.startBeat, c.endBeat))) return false;
  if (
    analysis?.confirmedBranchPhrases?.phrases.some((p) =>
      intersects(lo, hi, (p.firstBar - 1) * bar, p.lastBar * bar),
    )
  )
    return false;
  const tempo = project.originalAudio?.tempo ?? project.tempo,
    offset = project.originalAudio?.offsetSeconds ?? 0;
  const anchors = analysis?.leadEventAnchors;
  if (anchors && !Array.isArray(anchors.notes)) return false;
  const idsOnRecording = anchors?.notes.filter((a) => a && ids.includes(a.noteId)) ?? [];
  const cross = analysis?.separatorConflictReview;
  if (
    cross?.status === 'checked' &&
    (!Array.isArray(cross.intervals) ||
      cross.intervals.some(
        (span) =>
          !Array.isArray(span) ||
          span.length !== 2 ||
          !span.every(Number.isFinite) ||
          idsOnRecording.some((n) => intersects(n.startMs / 1000, n.endMs / 1000, span[0], span[1])),
      ))
  )
    return false;
  if (
    analysis?.uncertaintyIntervals?.some(
      (s) =>
        (s.partId === part.id || s.partId === 'vocals') &&
        (intersects(offset + (lo * 60) / tempo, offset + (hi * 60) / tempo, s.startSeconds, s.endSeconds) ||
          idsOnRecording.some((n) =>
            intersects(n.startMs / 1000, n.endMs / 1000, s.startSeconds, s.endSeconds),
          )),
    )
  )
    return false;
  return true;
}
