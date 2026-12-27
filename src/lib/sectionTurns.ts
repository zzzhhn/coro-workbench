import { byStart, ends, pc } from './recordingColours';
import type { SectionChord } from './sectionChords';
import type { NoteEvent, ScorePart } from './types';

type Pitch = NoteEvent & { midi: number };
type Desk = { v: ScorePart; events: Pitch[] };
type Turn = { desk: Desk; pad: Pitch; start: number; end: number; midi: number; cost: number };

// Inside the rhythm section's longer vowels, follow a change in the strong
// instrumental pitches into a different chord tone. Give one singer the
// motion and leave the other singers to sustain the sonority.
export function phraseTurns(
  slots: SectionChord[],
  rows: Desk[],
  lead: Pitch[],
  bass: Pitch[],
  added: Set<string>,
) {
  const overlaps = (n: Pitch, a: number, b: number) => ends(n) > a && n.start < b;
  const line = (n: Pitch, m: number) => Math.abs(n.midi - m);
  let until = -Infinity,
    count = 0;
  for (const s of slots) {
    const cells = s.band;
    if (!cells || cells.length < 3 || s.start < until || s.tones.length < 3) continue;
    const options: Turn[] = [];
    for (const [rank, desk] of rows.entries()) {
      const range = desk.v.range!;
      const support = desk.events.find((n) => added.has(n.id) && n.start <= s.start && ends(n) >= s.end);
      if (!support || support.duration < 1.5) continue;
      // Either move between adjacent vowels as a pickup, or describe a
      // turn over a common note that is held into the next harmony.
      const next = desk.events.filter((n) => n.start >= s.end && n.start < s.end + 0.75).sort(byStart)[0];
      for (let i = 1; i < cells.length; i++) {
        const start = s.start + i * 0.5;
        const end = s.end;
        const carried = ends(support) > end;
        if (
          start - support.start < 0.75 ||
          end - start > 1.5 ||
          (carried && ends(support) - end < 0.5) ||
          (next && !added.has(next.id))
        )
          continue;
        const words = lead.filter((n) => overlaps(n, start - 0.25, end));
        if (
          words.filter((n) => n.start >= start - 0.25).length > 1 ||
          words.some((n) => n.start === start || n.duration < 0.375)
        )
          continue;
        for (const [j, colour] of cells[i].slice(0, 4).entries()) {
          if (!s.tones.includes(colour)) continue;
          const midi = colour + 12 * Math.round((support.midi - colour) / 12);
          const step = line(support, midi);
          if (
            step === 0 ||
            step > 4 ||
            midi < range[0] ||
            midi > range[1] ||
            (next && (line(next, midi) > 5 || !line(next, midi)))
          )
            continue;
          const before = cells[i - 1].indexOf(colour);
          if (before >= 0 && before <= j) continue;
          if (
            !cells.slice(i).every((c) => c.includes(colour)) ||
            !(cells[i + 1] ?? cells[i - 1]).includes(colour) ||
            words.some((n) => line(n, midi) <= 1 || line(n, midi) === 13)
          )
            continue;
          if (
            rows.some(
              (r, k) =>
                k !== rank &&
                r.events.some(
                  (n) => overlaps(n, start, end) && (k < rank ? n.midi < midi + 2 : n.midi > midi - 2),
                ),
            ) ||
            bass.some((n) => overlaps(n, start, end) && n.midi >= midi - 1)
          )
            continue;
          const lift = bass.some((n) => n.start === start) || words.some((n) => ends(n) === start);
          const glide = next && (support.midi - midi) * (midi - next.midi) > 0;
          const cost =
            j +
            step * 0.35 +
            (next ? line(next, midi) * 0.3 : 0) -
            (lift ? 2 : 0) -
            (glide ? 2 : 0) +
            (words.length ? 1 : 0) +
            (desk.v.id.endsWith('2') ? -1.5 : rank * 0.4);
          options.push({ desk, pad: support, start, end, midi, cost });
        }
      }
    }
    const best = options.sort((a, b) => a.cost - b.cost)[0];
    if (!best) continue;
    const { desk, pad, start, end, midi } = best;
    const rest = ends(pad) - end;
    const note = {
      ...pad,
      id: pad.id + '-lift-' + start,
      start,
      duration: end - start,
      midi,
      lyric: 'du',
      velocity: pad.velocity * 1.1,
    };
    if (rest > 0) {
      const settle = { ...pad, id: pad.id + '-return-' + end, start: end, duration: rest, lyric: 'oo' };
      desk.events.push(settle);
      added.add(settle.id);
    }
    pad.duration = start - pad.start;
    desk.events.push(note);
    added.add(note.id);
    desk.events.sort(byStart);
    until = end + 1;
    count++;
  }
  return count;
}

// When no single pitch fits a whole chord (often a sung run), a vacant
// desk can join two shorter instrumental colours. Search in half-beat
// windows; the singer must be able to approach and leave both of them.
export function deskReplies(
  slots: SectionChord[],
  rows: Desk[],
  lead: Pitch[],
  bass: Pitch[],
  added: Set<string>,
) {
  const overlap = (n: Pitch, a: number, b: number) => n.start < b && ends(n) > a;
  let until = -Infinity,
    count = 0;
  for (const s of slots) {
    const cs = s.band;
    if (!cs || cs.length < 3 || s.start < until) continue;
    const melody = lead.filter((n) => overlap(n, s.start, s.end));
    if (
      !melody.length ||
      (!melody.some((n) => n.duration >= 0.75) && new Set(melody.map((n) => n.midi)).size < 3)
    )
      continue;
    const candidates: {
      d: Desk;
      at: number;
      split: number;
      stop: number;
      a: number;
      b: number;
      cost: number;
    }[] = [];
    for (const [index, d] of rows.entries()) {
      const [lo, hi] = d.v.range!;
      if (index > 1 || d.events.some((n) => overlap(n, s.start, s.end))) continue;
      const before = d.events
        .filter((n) => ends(n) <= s.start)
        .sort(byStart)
        .at(-1);
      const after = d.events.filter((n) => n.start >= s.end).sort(byStart)[0];
      const ok = (m: number, a: number, b: number) => {
        if (
          m < lo ||
          m > hi ||
          melody.some((n) => overlap(n, a, b) && (Math.abs(m - n.midi) <= 1 || Math.abs(m - n.midi) === 13))
        )
          return false;
        return (
          !rows.some(
            (r, j) =>
              index !== j &&
              r.events.some((n) => overlap(n, a, b) && (j < index ? n.midi < m + 2 : n.midi > m - 2)),
          ) && !bass.some((n) => overlap(n, a, b) && n.midi > m - 2)
        );
      };
      const peaks = cs.map((c, i) => {
        const t = s.start + i * 0.5;
        const offered = [];
        for (let m = lo; m <= hi; m++) {
          const u = c.indexOf(pc(m));
          if (u < 0 || u > 5 || !s.tones.includes(pc(m)) || !ok(m, t, t + 0.5)) continue;
          offered.push({ m, cost: u + Math.abs(m - (lo + hi) / 2) * 0.35 });
        }
        return offered;
      });
      for (let i = 1; i < peaks.length; i++)
        for (const x of peaks[i - 1])
          for (const y of peaks[i]) {
            const step = Math.abs(x.m - y.m);
            if (step < 2 || step > 5) continue;
            let a = i - 1,
              b = i + 1;
            while (a > 0 && a > i - 3 && peaks[a - 1].some((c) => c.m === x.m)) a--;
            while (b < peaks.length && b < i + 3 && peaks[b].some((c) => c.m === y.m)) b++;
            if (
              b - a < 3 ||
              (cs[i].includes(pc(x.m)) &&
                cs[i - 1].includes(pc(y.m)) &&
                !bass.some((n) => n.start === s.start + i * 0.5))
            )
              continue;
            const split = s.start + i * 0.5,
              at = s.start + a * 0.5,
              stop = s.start + b * 0.5;
            const jump = (n: Pitch | undefined, m: number, space: number) =>
              n && space < 2 ? Math.abs(n.midi - m) : 0;
            const left = before ? jump(before, x.m, at - ends(before)) : 0;
            const right = jump(after, y.m, (after?.start ?? Infinity) - stop);
            if (
              left > 7 ||
              right > 7 ||
              (before && x.m === before.midi && ends(before) === at) ||
              (after && y.m === after.midi && after.start === stop)
            )
              continue;
            const reply = melody.some((n) => ends(n) === at || ends(n) === split);
            const pressure = melody.filter((n) => n.start >= at && n.start < stop).length;
            const cost =
              x.cost +
              y.cost +
              step * 0.45 +
              (left + right) * 0.36 -
              (b - a) * 0.95 -
              (reply ? 1 : 0) +
              pressure * 0.35 -
              (d.v.id.endsWith('2') ? 2 : 0);
            candidates.push({ d, at, split, stop, a: x.m, b: y.m, cost });
          }
    }
    const pick = candidates.sort((a, b) => a.cost - b.cost)[0];
    if (!pick) continue;
    const { d, at, split, stop, a, b } = pick;
    for (const [start, duration, midi] of [
      [at, split - at, a],
      [split, stop - split, b],
    ]) {
      const id = 'colour-answer-' + d.v.id + '-' + start;
      d.events.push({
        id,
        start,
        duration,
        midi,
        lyric: start === at ? 'Doo' : 'oo',
        velocity: start === at ? 0.55 : 0.49,
        origin: 'arranged',
      });
      added.add(id);
    }
    d.events.sort(byStart);
    count++;
    until = stop + 2;
  }
  return count;
}
