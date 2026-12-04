import { metronomeGrid } from '../src/lib/audio';
import type { ScoreProject } from '../src/lib/types';

export { playheadX, readScoreSystems, type ScoreSystem } from '../src/lib/scorePlayhead';

export interface TimelineSegment {
  sourceStart: number;
  sourceEnd: number;
  targetStart: number;
}

type ScoreClock = Pick<ScoreProject, 'measures' | 'tempo' | 'timeSignature'>;
const BEAT_EPSILON = 1e-7;

function segmentEnd(segment: TimelineSegment): number {
  return segment.targetStart + segment.sourceEnd - segment.sourceStart;
}

/** Both clocks use quarter beats. A cut seeks to the next retained beat when possible. */
export function mappedVersionTime(
  time: number,
  from: ScoreClock,
  to: ScoreClock,
  fromSegments?: readonly TimelineSegment[],
  toSegments?: readonly TimelineSegment[],
): number {
  if (!fromSegments?.length && !toSegments?.length) return time;
  const beat = time * from.tempo / 60;
  const nextSegment = fromSegments?.findIndex(segment => segment.targetStart > beat + BEAT_EPSILON) ?? -1;
  const fromSegment = nextSegment === 0 ? undefined : fromSegments?.at(nextSegment < 0 ? -1 : nextSegment - 1);
  const sourceBeat = fromSegment
    ? Math.min(fromSegment.sourceEnd, fromSegment.sourceStart + Math.max(0, beat - fromSegment.targetStart))
    : fromSegments?.[0]?.sourceStart ?? beat;
  const retained = toSegments?.find(segment => sourceBeat < segment.sourceEnd - BEAT_EPSILON);
  const targetBeat = retained
    ? retained.targetStart + Math.max(0, sourceBeat - retained.sourceStart)
    : toSegments?.length ? segmentEnd(toSegments[toSegments.length - 1]) : sourceBeat;
  const end = to.measures * metronomeGrid(to).measure;
  return Math.max(0, Math.min(targetBeat, end)) * 60 / to.tempo;
}

export function playbackPosition(time: number, score: ScoreClock) {
  const { measure, step } = metronomeGrid(score);
  // Media seek timestamps may round down to the preceding millisecond.
  const rawBeat = Math.max(0, time * score.tempo / 60);
  const nearestPulse = Math.round(rawBeat / step) * step;
  const onPulse = Math.abs(nearestPulse - rawBeat) <= .002 * score.tempo / 60;
  const beat = Math.min(score.measures * measure, onPulse ? nearestPulse : rawBeat);
  const bar = Math.min(score.measures, Math.floor((beat + BEAT_EPSILON) / measure) + 1);
  const pulse = Math.min(Math.round(measure / step), Math.floor((beat - (bar - 1) * measure + BEAT_EPSILON) / step) + 1);
  return { beat, bar, pulse };
}
