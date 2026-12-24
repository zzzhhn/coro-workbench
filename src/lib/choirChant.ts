import { type Phrase, type Sketch } from './choirGesture';
import { voices } from './choirLift';
import { currentUpperTurns } from './independentVocals';
import type { Lift } from './recordingLift';
import { pc } from './recordingColours';
import type { ScorePart, ScoreProject } from './types';

type Turn = ReturnType<typeof currentUpperTurns>[number]['notes'];
const median = (ns: number[]) => ns.sort((a, b) => a - b)[Math.floor(ns.length / 2)];

// Recover a recurring three-note turn from *independent* upper entries.
// Votes for the two changes of pitch and their rhythms are separate: one
// guide may sustain a note that a neighbouring repeat articulates twice.
function contour(turns: Turn[], top: number, period: number) {
  const cells = turns.flatMap((ns) =>
    ns.flatMap((n) => {
      if (n.midi !== top || n.start % period !== 0) return [];
      const cell = ns.filter((m) => m.start >= n.start && m.start < n.start + period);
      if (cell.length !== 3 || cell.some((m) => Math.abs(m.midi - top) > 4)) return [];
      return [cell.map((m) => ({ ...m, t: m.start - n.start }))];
    }),
  );
  if (cells.length < 3) return;
  const intervals = turns.flatMap((row) =>
    row.filter((n) => n.midi === top - 1 && n.start % period > 0).map((n) => n.start % period),
  );
  const steps = [median([...cells.map((c) => c[1].t), ...intervals]), median(cells.map((c) => c[2].t))];
  const down = cells.find((row) => row[1].midi === top - 1 && row[2].midi === top - 2);
  const shared = cells.filter((r) => r[2].midi === top - 2 || r.some((m) => m.midi === top - 1));
  if (!down || shared.length < 3 || steps[0] < 0.5 || steps[1] - steps[0] < 0.5 || period - steps[1] < 0.5)
    return;
  return down.map((n, i) => ({ t: i ? steps[i - 1] : 0, m: n.midi, to: steps[i] ?? period }));
}

function chant(line: Sketch, lift: Lift, turns: Turn[]) {
  const {
    start,
    steps: [left, middle, arrival],
    melody,
    reply,
  } = lift;
  const opening = turns.filter((row) => row[0].start >= start && row[0].start < start + 8);
  const head = opening[0]?.[0];
  if (
    !head ||
    head.start !== start ||
    !arrival ||
    pc(head.midi - left.root) !== 11 ||
    !reply.some((n) => n.duration >= 0.5) ||
    !melody.some((n) => pc(n.midi! - arrival.root) === 0)
  )
    return false;
  const cell = contour(turns, head.midi, middle.t);
  if (!cell) return false;
  const sing = voices(line),
    land = arrival.root;
  // Give the top singer a whole bar to set up an exposed register change.
  // The other soprano completes the low turn and keeps the response.
  const highReturn = turns.some((ns) => ns[0].start === line.stop && ns[0].midi - cell.at(-1)!.m > 12);
  for (let i = 0; i <= 4; i += middle.t) {
    if (!opening.some((row) => row.some((n) => n.start >= start + i && n.start < start + i + middle.t)))
      continue;
    for (const { t, to, m } of cell) {
      sing(highReturn && i === 4 ? 's2' : 's', i + t, m, i + to, t ? 'oo' : 'Wa', t ? 0.49 : 0.58);
      if (i < 4) sing('s2', i + t, m, i + to, t ? 'oo' : 'Wa', 0.34);
    }
  }
  const accent = pc(melody[0].midi! - left.root) === 7;
  const tail = reply.at(-1)!;
  const end = tail.start - start;
  if (end >= 6.75 && end <= 7.25) {
    const call = accent ? 7 : 5,
      answer = accent ? 5 : 7;
    if (!highReturn) sing('s2', end - 1.5, land + call, end - 1, 'du');
    sing('s2', end - 1, land + call, end - 0.5, 'du');
    sing('s2', end - 0.5, land + answer, end, 'wa');
    sing('s2', end, land + 4, 7.75, 'oo');
  }
  sing('t', 0, left.root, middle.t, 'Mm');
  sing('t', middle.t, middle.root, arrival.t);
  sing('t', arrival.t, land + 7, 7, 'Ah');
  for (const d of ['a', 'a2'] as const) {
    if (accent || d === 'a') {
      sing(d, 0, left.root + (accent ? 7 : 4), middle.t - 0.25, 'Mm', d === 'a' ? 0.46 : 0.32);
      sing(d, middle.t, middle.root + 4, arrival.t, 'oo', d === 'a' ? 0.46 : 0.32);
      sing(d, arrival.t, land, 5.5, 'ah', d === 'a' ? 0.46 : 0.32);
    } else sing(d, 4, land, 5.5, 'ah', 0.34);
    if (end >= 6.75 && end <= 7.25) {
      const level = d === 'a' ? 0.49 : 0.34;
      sing(d, end - 1, land + 3, end - 0.5, 'du', level);
      sing(d, end - 0.5, land + 2, end - 0.25, 'wa', level);
      sing(d, end - 0.25, land, end + 0.5, 'oo', level);
    }
  }
  return line.commit(16);
}
// A high answer at the close can recall the opening singer. Only do this
// where a new upper contour has the same register, peak and approach.
// Borrow the tail from the actual entrance, not a fixed set of pitches.
function reprise(stage: Phrase, line: Sketch, lift: Lift, turns: Turn[]) {
  const {
    start,
    steps: [left, middle],
    second,
    tint,
  } = lift;
  const row = turns.find((row) => row[0].start === start);
  const opening = stage.parts.s.notes.filter(
    (n) => n.sourceRef && n.id.startsWith('opening-') && n.start < start,
  );
  const peak = row?.[0].midi;
  if (
    !tint ||
    !row ||
    row.length < 5 ||
    !peak ||
    pc(peak - left.root) !== 11 ||
    opening.filter((n) => n.midi === peak + stage.shift).length < 3 ||
    !row.some((m) => m.midi === peak - 1)
  )
    return false;
  const pulses = row.filter((n) => n.midi === peak);
  const falls = row.filter((n) => n.midi < peak);
  const turn = falls.at(-1)!;
  const beat = pulses.at(-1)!.start - start;
  if (beat < 3 || beat > 3.75 || turn.start >= start + beat || falls.length < 2 || row.indexOf(turn) < 1)
    return false;
  const sing = voices(line);
  const next = beat + (turn.start - row[row.indexOf(turn) - 1].start);
  // One small appoggiatura for each launch, with the neighbouring steps
  // merged into the vowel. Release enough air before starting a new call.
  const calls = row.filter((n, i) => !i || n.midi !== row[i - 1].midi);
  for (const [i, n] of calls.entries()) {
    const t = n.start - start,
      stop = calls[i + 1]?.start - start || next;
    sing(
      's',
      t,
      n.midi === peak ? peak : peak - 1,
      stop - (n.midi < peak ? 0.25 : 0),
      i ? 'u' : 'Wu',
      0.56,
      peak,
    );
  }
  const fall = opening.find((n) => n.midi && n.midi < peak + stage.shift - 2 && n.duration >= 0.5);
  const rest = fall && opening.find((n) => n.start > fall.start && n.midi && n.midi < fall.midi! - 1);
  if (fall && rest && next <= 5) {
    const change = 4 + tint,
      release = change + rest.start - fall.start;
    sing('s', next, peak - 1, change, 'u', 0.54, peak);
    for (const d of ['s', 's2'] as const) {
      const level = d === 's' ? 0.55 : 0.36;
      sing(d, change, fall.midi! - stage.shift, release, 'Wu', level, peak - 4);
      sing(d, release, rest.midi! - stage.shift, 7.5, 'oo', level, peak - 7);
    }
  }
  const land = second.bass[0].midi!;
  sing('a', 0, left.root + 4, middle.t, 'Mm');
  sing('a', middle.t, middle.root + 2, 3.75);
  sing('t', 0, left.root, middle.t, 'Mm');
  sing('t', middle.t, middle.root + 11, 3.75);
  for (const d of ['a', 't'] as const) {
    const degree = d === 't' ? 4 : 11;
    sing(d, 4, land + degree, 4 + tint, 'Oo');
    sing(d, 4 + tint, land + degree - 1, 7.25);
  }
  return line.commit(12);
}

// Under a final run of short syllables, echo the highest *available*
// measured guide and walk down to the resting note with the other singer.
function cadence(line: Sketch, lift: Lift, previous: Lift | undefined) {
  const {
    start,
    steps: [left, middle, arrival],
    guide,
    reply,
  } = lift;
  if (
    !arrival ||
    !previous ||
    previous.release !== 'drop' ||
    previous.start + 8 !== start ||
    previous.mode !== 'chant' ||
    reply.filter((n) => n.duration <= 0.25).length < 4
  )
    return false;
  const upper = guide.filter(
    (n) => n.start >= start + 4 && n.midi! >= arrival.root + 19 && n.duration >= 0.5,
  );
  if (
    upper.length !== 2 ||
    upper[0].midi! - upper[1].midi! < 2 ||
    upper[1].duration < 1 ||
    upper[0].start - start < 5 ||
    upper[1].start - start > 7
  )
    return false;
  const sing = voices(line),
    third = upper[0].midi!,
    rest = upper[1].midi!,
    top = rest + 7;
  const change = upper[0].start - start,
    close = upper[1].start - start;
  const calls = lift.melody.filter(
    (n) => n.midi && n.midi > Math.min(...lift.melody.map((m) => m.midi!)) && n.start < start + middle.t,
  );
  for (const n of calls) {
    const t = n.start - start + 0.25;
    sing('s', t, top, t + 0.75, 'Wu', 0.53, top);
  }
  sing('s', change - 0.5, top, change, 'Wu', 0.55, top);
  sing('s', change, third, close, 'oo', 0.55, third);
  sing('s', close, rest + 2, 7, 'ah', 0.53, rest);
  sing('s', 7, rest, 8, 'oo', 0.49, rest);
  sing('a', 0, left.root + 4, middle.t, 'Mm');
  sing('a', middle.t, middle.root + 7, arrival.t);
  sing('a', arrival.t, arrival.root + 4, 6.75, 'Ah');
  sing('t', 0, left.root, middle.t, 'Mm');
  sing('t', middle.t, middle.root, arrival.t);
  sing('t', arrival.t, arrival.root + 7, 6.75, 'Ah');
  return line.commit(9);
}

export function chantVoices(source: ScoreProject, lead: ScorePart, stage: Phrase, lifts: Lift[]) {
  const turns = currentUpperTurns(source, lead).map((t) => t.notes);
  if (!turns.length) return 0;
  return lifts.filter((lift, i) => {
    if (lift.mode !== 'chant') return false;
    const line = stage.phrase(lift.start, 8, 'turn');
    if (!line) return false;
    if (lift.release === 'drop') return reprise(stage, line, lift, turns);
    if (lift.release !== 'ring') return false;
    if (turns.some((row) => row[0].start === lift.start)) return chant(line, lift, turns);
    return cadence(line, lift, lifts[i - 1]);
  }).length;
}
