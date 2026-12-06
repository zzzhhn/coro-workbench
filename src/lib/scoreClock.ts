import type { ScoreProject, StaffSymbol } from './types';

type Segment = { beat: number; seconds: number; period: number; slope: number };

// Linear change in seconds per quarter. Integrate for scheduling and invert
// the same curve for the cursor, including seeks into the middle of a rit.
export function scoreClock(project: Pick<ScoreProject, 'parts' | 'tempo' | 'measures' | 'timeSignature'>) {
  const bar = project.timeSignature[0] * 4 / project.timeSignature[1];
  const end = project.measures * bar;
  const base = 60 / project.tempo;
  const marks = new Map<number, StaffSymbol>();
  for (const part of project.parts) {
    for (const mark of part.symbols ?? []) {
      if (mark.beat >= end || marks.has(mark.beat)) continue;
      if (['tempo-rit', 'tempo-rall', 'tempo-a-tempo', 'tempo-primo'].includes(mark.tool))
        marks.set(mark.beat, mark);
    }
  }
  const segments: Segment[] = [{ beat: 0, seconds: 0, period: base, slope: 0 }];
  function elapsed(s: Segment, beat: number) {
    const n = beat - s.beat;
    return s.seconds + n * (s.period + n * s.slope / 2);
  }
  function append(beat: number, period: number, slope = 0) {
    const prev = segments[segments.length - 1];
    if (beat === prev.beat) segments.pop();
    segments.push({ beat, seconds: elapsed(prev, beat), period, slope });
  }
  const ordered = [...marks.values()].sort((a, b) => a.beat - b.beat);
  for (const [i, mark] of ordered.entries()) {
    const start = mark.beat;
    if (mark.tool === 'tempo-a-tempo' || mark.tool === 'tempo-primo') {
      append(start, base);
      continue;
    }
    // A point marking from the palette has no written end. Allow up to two
    // bars, then hold the new tempo until an explicit return to tempo.
    const stop = Math.min(end, ordered[i + 1]?.beat ?? end, mark.endBeat ?? start + 2 * bar);
    const period = segments[segments.length - 1].period;
    const target = base / 0.72;
    append(start, period, (target - period) / (stop - start));
    append(stop, target);
  }
  function at(value: number, key: 'beat' | 'seconds') {
    let lo = 0, hi = segments.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (segments[mid][key] <= value) lo = mid;
      else hi = mid;
    }
    return segments[lo];
  }
  return {
    seconds(beat: number) {
      return elapsed(at(beat, 'beat'), beat);
    },
    beat(seconds: number) {
      const s = at(seconds, 'seconds');
      const t = seconds - s.seconds;
      if (t <= 0 || !s.slope) return s.beat + t / s.period;
      return s.beat + 2 * t / (s.period + Math.sqrt(s.period ** 2 + 2 * s.slope * t));
    },
  };
}
