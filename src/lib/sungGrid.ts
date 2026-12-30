import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS } from './vocalBreathing';

const eps = 1e-6;
const straight = (t: number) => Math.abs(t * 4 - Math.round(t * 4)) < eps;
const end = (n: NoteEvent) => n.start + n.duration;
const fine = (n: NoteEvent) => !straight(n.start) || !straight(end(n));

function binary(n: NoteEvent) {
  return [n.start, end(n)].every((t) => Math.abs(t * 16 - Math.round(t * 16)) < eps);
}
type Rehearsal = { attacks: Set<number>; bass: boolean; radius: number };
function choices(t: number, radius = 0.125) {
  const ticks: number[] = [];
  for (let k = Math.ceil((t - radius - eps) * 4); k <= (t + radius + eps) * 4; k++) ticks.push(k / 4);
  return ticks;
}
type Step = { at: number; cost: number; prev?: Step };

// Solve a connected run of boundaries as a unit. Two attacks may never
// merge. A sung rest of at least a sixteenth stays a rest. If no legal
// spelling fits the timing budget, leave that run completely alone.
function fitBoundaries(times: number[], gaps: Set<number>, breath: number, rehearsal?: Rehearsal) {
  let path: Step[] = [{ at: times[0], cost: 0 }];
  for (let j = 1; j < times.length; j++) {
    const t = times[j],
      diff = t - times[j - 1];
    const minimum =
      gaps.has(j) && diff >= breath - eps ? breath : gaps.has(j) && diff < 0.25 - eps ? 0 : 0.25;
    const next: Step[] = [];
    const fixed = rehearsal && j === times.length - 1;
    for (const at of fixed ? [t] : choices(t, rehearsal?.radius)) {
      let best: Step | undefined;
      for (const prev of path) {
        const width = at - prev.at;
        if (width < minimum - eps) continue;
        // Introduce movement only when necessary. On equally close ticks
        // bass favors the eighth-note pulse over another syncopation.
        const weight = rehearsal?.attacks.has(j) ? 2 : 1;
        const weak = Number.isInteger(at * 2) ? 0 : rehearsal?.bass ? 0.105 : 0.02;
        const clipped = rehearsal?.bass && gaps.has(j) && diff < 0.25 - eps && width > eps;
        const cost =
          prev.cost + weight * Math.abs(at - t) + 0.3 * Math.abs(width - diff) + weak + (clipped ? 0.16 : 0);
        if (!best || cost < best.cost) best = { at, cost, prev };
      }
      if (best) next.push(best);
    }
    if (!next.length) return;
    path = next;
  }
  let cursor: Step | undefined = path.sort((a, b) => a.cost - b.cost)[0];
  const grid: number[] = [];
  for (let j = times.length - 1; j >= 0 && cursor; j--, cursor = cursor.prev) grid[j] = cursor.at;
  return grid;
}

function roundRun(times: number[], gaps: Set<number>, breath: number) {
  const grid = fitBoundaries(times, gaps, breath);
  return grid && new Map(times.map((t, i) => [t, grid[i]]));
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

// A clean drum part says nothing about how the bassist released each note.
// Solve attacks, releases and intervening silences together. Clamping note
// lengths independently would leave short rests and notes tied over a bar.
function rehearsalLine(
  v: ScorePart,
  limit: number,
  tempo: number,
  conflict?: (at: number) => void,
): ScorePart {
  if (!v.notes.some(fine)) return v;
  const notes = v.notes.slice().sort((a, b) => a.start - b.start);
  const changed = new Map<NoteEvent, NoteEvent>();
  const bass = v.role === 'bass';
  const breath = (tempo * MIN_BREATH_SECONDS) / 60;
  function fit(start: number, until: number, left: number, right: number) {
    const run = notes.slice(start, until);
    if (!run.some(fine)) return;
    const times = [left];
    const gaps = new Set<number>();
    const attacks: number[] = [];
    const gap = (t: number) => {
      if (t <= times.at(-1)! + eps) return;
      gaps.add(times.length);
      times.push(t);
    };
    for (const n of run) {
      gap(n.start);
      attacks.push(times.length - 1);
      // Some engines materialize the very same gap as a rest event.
      if (n.midi === null) gaps.add(times.length);
      times.push(end(n));
    }
    gap(right);
    // First use only nearest legal ticks. Allow neighbours to give way
    // when there are several short syllables in succession.
    const attackSet = new Set(attacks.filter((_, i) => run[i].midi !== null));
    for (const radius of [0.125, 0.25, 0.5]) {
      const grid = fitBoundaries(times, gaps, breath, { attacks: attackSet, bass, radius });
      if (!grid) continue;
      for (const [i, n] of run.entries()) {
        const at = grid[attacks[i]],
          stop = grid[attacks[i] + 1];
        if (Math.abs(at - n.start) > eps || Math.abs(stop - end(n)) > eps)
          changed.set(n, { ...n, start: at, duration: stop - at });
      }
      return;
    }
    // No legal spelling for the entire run. Retry independent phrases
    // either side of a real rest, keeping every attack in the dense one.
    // Split near the middle to bound recursion on long recordings.
    const middle = (start + until) / 2;
    let split = -1;
    for (let k = start + 1; k < until; k++) {
      if (notes[k].start - end(notes[k - 1]) < 2 * breath + 0.25 - eps) continue;
      if (split < 0 || Math.abs(k - middle) < Math.abs(split - middle)) split = k;
    }
    if (split < 0) {
      conflict?.(run.find(fine)!.start);
      return;
    }
    const cut = Math.round((notes[split].start + end(notes[split - 1])) * 2) / 4;
    fit(start, split, left, cut);
    fit(split, until, cut, right);
  }
  let start = 0,
    left = 0;
  function protect(first: number, after: number, stop: number) {
    fit(start, first, left, notes[first].start);
    start = after;
    left = stop;
  }
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    // Protect only the connected polyphonic island, including any long
    // note underneath shorter attacks. Other phrases are still monophonic.
    let stop = end(n),
      after = i + 1;
    while (after < notes.length && notes[after].start < stop - eps) {
      stop = Math.max(stop, end(notes[after++]));
    }
    if (after > i + 1) {
      const unresolved = notes
        .slice(i, after)
        .find((e) => fine(e) && !e.sourceTuplet && e.origin !== 'manual');
      if (unresolved) conflict?.(unresolved.start);
      protect(i, after, stop);
      i = after - 1;
      continue;
    }
    // A complete measured triplet may arrive without MusicXML metadata.
    // Keep the entire beat, not isolated thirds left over from tracing a stem.
    if (
      Number.isInteger(n.start) &&
      i + 2 < notes.length &&
      notes
        .slice(i, i + 3)
        .every((e, k) => Math.abs(e.start - n.start - k / 3) < eps && Math.abs(e.duration - 1 / 3) < eps)
    ) {
      protect(i, i + 3, end(notes[i + 2]));
      i += 2;
      continue;
    }
    // Grace notes travel with their host and have no separate metrical slot.
    if (
      (n.origin === 'arranged' || n.origin === 'transcribed') &&
      !n.sourceTuplet &&
      !n.writtenPitch &&
      !n.ornament &&
      !n.retainedLeadEvent
    )
      continue;
    protect(i, i + 1, end(n));
  }
  fit(start, notes.length, left, limit);
  if (!changed.size) return v;
  // A collapsed automatic spacer has no written glyph. Never drop an attack.
  const projected = v.notes
    .map((n) => changed.get(n) ?? n)
    .filter((n) => n.midi !== null || n.duration > eps);
  return { ...v, notes: projected };
}

// Keep the draft editable even when an unusually dense passage needs a
// human decision. Delivery checks inspect the actual engraving separately.
export function rhythmWarnings(p: ScoreProject): string[] {
  if (p.source.kind !== 'audio' || p.arrangement?.sungGrid !== 'vocal-sixteenth') return [];
  const bar = (p.timeSignature[0] * 4) / p.timeSignature[1];
  return p.parts.flatMap((v) => {
    let first: number | undefined;
    rehearsalLine(v, p.measures * bar, p.tempo, (at) => {
      first ??= at;
    });
    return first === undefined
      ? []
      : [`${v.shortName} 第 ${1 + Math.floor(first / bar)} 小节节奏过密或有重叠，已保留原起音，请复核。`];
  });
}

// Use the same read-only projection for engraving, score playback and MIDI.
// Keep the measured recording, original word anchors and manual edits intact.
export function writtenVoice(p: ScoreProject, v: ScorePart) {
  if (p.source.kind === 'audio' && p.arrangement?.sungGrid === 'vocal-sixteenth')
    return rehearsalLine(v, (p.measures * p.timeSignature[0] * 4) / p.timeSignature[1], p.tempo);
  return v.role === 'lead' &&
    p.source.kind === 'audio' &&
    p.arrangement?.sungGrid === 'straight-sixteenth' &&
    !p.arrangement.locks?.length
    ? singableGrid(v, 4 * p.measures, p.tempo, true)
    : v;
}

export function writtenGroove(p: ScoreProject) {
  const parts = p.parts.map((v) => writtenVoice(p, v));
  return parts.some((v, i) => v !== p.parts[i]) ? { ...p, parts } : p;
}
