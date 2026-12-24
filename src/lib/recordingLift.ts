import { harmonicSteps, includesTone, pc, supports, type Colour, type Move } from './recordingColours';
import type { NoteEvent, ScorePart } from './types';
import { hasPitch } from './vocalDelivery';

export type Lift = {
  start: number;
  steps: Move[];
  first: Colour;
  second: Colour;
  melody: NoteEvent[];
  reply: NoteEvent[];
  guide: NoteEvent[];
  mode: 'opening' | 'sustain' | 'chant' | 'running';
  release: 'drop' | 'walk' | 'rebound' | 'turn' | 'ring';
  tint?: number;
  entry: boolean;
  number: number;
  consecutive: boolean;
  extended: boolean;
  toChant: boolean;
};

// Require a rising, recurring bass sequence with *measured* sustained
// upper structures, not just a string of major chord symbols. Identical
// changes can carry a held chorus, rapid text or a wordless opening.
export function recordedLifts(colours: Map<number, Colour>, lead: ScorePart, guide: ScorePart) {
  const candidates: Lift[] = [];
  const firstWord = Math.min(...lead.notes.map((n) => n.start));
  const local = (part: ScorePart, a: number) =>
    part.notes.filter((n) => hasPitch(n) && n.start >= a && n.start < a + 4);
  for (const [start, first] of colours) {
    const second = colours.get(start + 4);
    if (!second || second.pitches.filter((r) => r.length >= 3).length < 6) continue;
    const steps = harmonicSteps(first, second),
      [left, middle, arrival] = steps;
    if (
      steps.length < 2 ||
      steps.length > 3 ||
      left.t !== 0 ||
      !includesTone(left.pitches, left.root + 11) ||
      middle.t < 1 ||
      middle.t > 2.5 ||
      !steps.slice(1).every((s, i) => [1, 2, 3].includes(pc(s.root - steps[i].root)))
    )
      continue;
    const melody = local(lead, start),
      reply = local(lead, start + 4);
    const held = melody.some((n) => n.duration >= 3 && n.start === start);
    const chant =
      melody.length >= 6 &&
      melody.filter((n) => n.start % 0.5 === 0 && n.duration >= 0.5).length >= 0.75 * melody.length;
    const mode = start + 4 <= firstWord ? 'opening' : held ? 'sustain' : chant ? 'chant' : 'running';
    const bass = second.bass.filter((n) => n.start >= start + 4);
    let release: Lift['release'], tint: number | undefined;
    if (arrival) {
      if (
        arrival.t < 3 ||
        !includesTone(arrival.pitches, arrival.root + 4) ||
        second.pitches.slice(0, 3).filter((row) => supports(row, arrival.root, [2, 4, 7, 11]) >= 3).length < 2
      )
        continue;
      const degrees = bass.map((n) => pc(n.midi! - arrival.root));
      if (degrees.some((m) => ![0, 2, 7].includes(m))) continue;
      release = !bass.length
        ? 'ring'
        : degrees.includes(2)
          ? 'walk'
          : bass[0].start >= start + 6.25
            ? 'rebound'
            : 'turn';
    } else {
      // The same bass holds under a chromatic change of both the third
      // and the seventh. Allow the coarse label to have missed one side.
      if (!bass[0] || bass[0].start !== start + 4 || pc(bass[0].midi! - middle.root) !== 7) continue;
      const r = bass[0].midi!;
      const light = second.pitches.map((row) => supports(row, r, [4, 11]));
      const dark = second.pitches.map((row) => supports(row, r, [3, 10]));
      const boundary = dark.findIndex((n, j) => n === 2 && dark[j + 1] === 2 && !light[j]);
      if (boundary < 2 || boundary > 5 || light.slice(0, boundary).filter((n) => n === 2).length < 2)
        continue;
      release = 'drop';
      tint = boundary / 2;
    }
    candidates.push({
      start,
      first,
      second,
      steps,
      mode,
      melody,
      reply,
      guide: local(guide, start + 4),
      release,
      tint,
      entry: false,
      number: 0,
      consecutive: false,
      extended: false,
      toChant: false,
    });
  }
  const lifts = candidates.filter((c) =>
    candidates.some(
      (b) =>
        b !== c &&
        b.steps.length === c.steps.length &&
        b.steps.every((move, i) => move.t === c.steps[i].t && pc(move.root - c.steps[i].root) === 0),
    ),
  );
  let group = 0;
  for (const [index, lift] of lifts.entries()) {
    const prev = lifts[index - 1];
    lift.entry = !prev || prev.start + 8 !== lift.start;
    if (lift.entry) group = index;
    const next = lifts[index + 1];
    lift.toChant = next?.mode === 'chant' && next.start === lift.start + 8 && lift.mode === 'sustain';
    // A return after a gap is a fresh entrance. Develop only *unbroken*
    // repeats of this same rhythm and destination within a longer chorus.
    lift.extended = lifts
      .slice(group, index)
      .some(
        (before) =>
          before.mode === lift.mode &&
          before.release === lift.release &&
          before.steps.length === lift.steps.length &&
          before.steps.every((s, j) => s.t === lift.steps[j].t && pc(s.root - lift.steps[j].root) === 0),
      );
    lift.number = lifts
      .slice(0, index)
      .filter((b) => b.mode === lift.mode && b.release === lift.release).length;
    lift.consecutive = !!prev && !lift.entry && lift.mode === 'sustain' && prev.release === 'turn';
  }
  return lifts;
}
