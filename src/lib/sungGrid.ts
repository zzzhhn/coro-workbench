import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS } from './vocalBreathing';

const eps = 1e-6;
const straight = (t: number) => Math.abs(t * 4 - Math.round(t * 4)) < eps;
const end = (n: NoteEvent) => n.start + n.duration;
const fine = (n: NoteEvent) => !straight(n.start) || !straight(end(n));

// Only infer a straight pulse where repeated drum AND bass attacks show
// sub-sixteenth jitter. Isolated pickups, rubato singing and triplets alone
// are not evidence that the entire score should be rewritten.
export function measuredGroove(p: ScoreProject) {
  if (
    p.source.kind !== 'audio' ||
    p.arrangement?.options.vocalWriting !== 'ensemble-2' ||
    p.arrangement.options.engine !== 'groove' ||
    p.timeSignature.join('/') !== '4/4'
  )
    return false;
  return ['percussion', 'bass'].every((role) =>
    p.parts.some(
      (v) =>
        v.role === role &&
        new Set(
          v.notes.filter((n) => fine(n) && !n.sourceTuplet && binary(n)).map((n) => Math.floor(n.start / 4)),
        ).size >= Math.max(3, p.measures / 8),
    ),
  );
}
function binary(n: NoteEvent) {
  return [n.start, end(n)].every((t) => Math.abs(t * 16 - Math.round(t * 16)) < eps);
}
function choices(t: number) {
  return [Math.floor(t * 4) / 4, Math.ceil(t * 4) / 4].filter(
    (x, i, a) => a.indexOf(x) === i && Math.abs(x - t) <= 0.125 + eps,
  );
}
type Step = { at: number; cost: number; prev?: Step };

// Solve a connected run of boundaries as a unit. Two attacks may never
// merge. A sung rest of at least a sixteenth stays a rest. If no legal
// spelling fits the timing budget, leave that run completely alone.
function roundRun(times: number[], gaps: Set<number>, breath: number) {
  let path: Step[] = [{ at: times[0], cost: 0 }];
  for (let j = 1; j < times.length; j++) {
    const t = times[j],
      diff = t - times[j - 1];
    const minimum =
      gaps.has(j) && diff >= breath - eps ? breath : gaps.has(j) && diff < 0.25 - eps ? 0 : 0.25;
    const next: Step[] = [];
    for (const at of choices(t)) {
      let best: Step | undefined;
      for (const prev of path) {
        const width = at - prev.at;
        if (width < minimum - eps) continue;
        const cost =
          prev.cost + Math.abs(at - t) + 0.3 * Math.abs(width - diff) + (Number.isInteger(at * 2) ? 0 : 0.02);
        if (!best || cost < best.cost) best = { at, cost, prev };
      }
      if (best) next.push(best);
    }
    if (!next.length) return;
    path = next;
  }
  let cursor: Step | undefined = path.sort((a, b) => a.cost - b.cost)[0];
  const grid = new Map<number, number>();
  for (let j = times.length - 1; j >= 0 && cursor; j--, cursor = cursor.prev) grid.set(times[j], cursor.at);
  return grid;
}

export function singableGrid(v: ScorePart, limit: number, tempo: number, lead = false): ScorePart {
  const notes = v.notes.slice().sort((a, b) => a.start - b.start);
  if (!notes.some(fine) || notes.some((n, i) => i > 0 && n.start < end(notes[i - 1]) - eps)) return v;
  const tied = new Set(notes.map((n) => n.tieTo || n.slurTo).filter(Boolean));
  const changed = new Map<NoteEvent, NoteEvent>();
  let times: number[] = [0],
    gaps = new Set<number>(),
    group: NoteEvent[] = [];
  function flush(stop: number, restAfter = 0) {
    if (stop > times.at(-1)! + eps) {
      gaps.add(times.length);
      times.push(stop);
    }
    if (group.some(fine) && straight(times[0]) && straight(stop)) {
      const breath = (tempo * MIN_BREATH_SECONDS) / 60;
      // A short pickup between two breaths can use a little of the first
      // rest if the release still guarantees a full breath afterwards.
      const at =
        roundRun(times, gaps, breath) ??
        (group.length === 1 && restAfter >= breath + 0.125 ? roundRun(times, gaps, Infinity) : undefined);
      if (at)
        for (const n of group) {
          const start = at.get(n.start),
            until = at.get(end(n));
          if (
            start != null &&
            until != null &&
            until - start >= 0.25 &&
            (start !== n.start || until !== end(n))
          )
            changed.set(n, { ...n, start, duration: until - start });
        }
    }
    times = [stop];
    gaps = new Set();
    group = [];
  }
  for (const [i, n] of notes.entries()) {
    if (
      !binary(n) ||
      n.origin !== (lead ? 'transcribed' : 'arranged') ||
      n.tieTo ||
      n.slurTo ||
      tied.has(n.id) ||
      n.sourceTuplet ||
      n.graceBefore ||
      n.ornament ||
      n.retainedLeadEvent ||
      n.writtenPitch ||
      n.vocalTask === 'lead-response' ||
      n.vocalDelivery === 'spoken'
    ) {
      flush(n.start);
      times = [end(n)];
      continue;
    }
    if (straight(n.start)) flush(n.start);
    if (n.start > times.at(-1)! + eps) {
      gaps.add(times.length);
      times.push(n.start);
    }
    times.push(end(n));
    group.push(n);
    if (straight(end(n))) flush(end(n), (notes[i + 1]?.start ?? limit) - end(n));
  }
  flush(limit);
  return !changed.size ? v : { ...v, notes: v.notes.map((n) => changed.get(n) ?? n) };
}

// Preserve the captured performance on the lead and its original word
// anchors. Engrave the same attacks with readable durations on both sheets.
export function writtenGroove(p: ScoreProject) {
  if (
    p.source.kind !== 'audio' ||
    p.arrangement?.sungGrid !== 'straight-sixteenth' ||
    p.arrangement.locks?.length
  )
    return p;
  return {
    ...p,
    parts: p.parts.map((v) => (v.role === 'lead' ? singableGrid(v, 4 * p.measures, p.tempo, true) : v)),
  };
}
