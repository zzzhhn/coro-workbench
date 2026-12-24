import { type Desk, type Phrase, type Sketch } from './choirGesture';
import type { Lift } from './recordingLift';
import { includesTone, pc, snap } from './recordingColours';

// Chord names can lag the bass. Start from the measured third and seventh;
// pass the fifth or ninth between singers rather than moving every voice in
// parallel. The lead already sounds the brightest note of the first chord.
export function voices(line: Sketch) {
  const centers: Record<Desk, number> = { s: 68, s2: 65, a: 61, a2: 59, t: 56, b: 44 };
  return (
    d: Desk,
    t: number,
    tone: number,
    until: number,
    word = 'oo',
    strength = 0.48,
    center = centers[d],
  ) => line.put(d, t, line.fit(d, tone, center), Math.round((until - t) * 4) / 4, word, strength);
}
type Write = ReturnType<typeof voices>;

/** Turn the upper neighbour above the measured chord into a long line.
 * With a descant already present, use the second soprano to carry the
 * contrary motion. Otherwise give both upper parts an independent line. */
function prelude(line: Sketch, lift: Lift) {
  const {
    steps: [left, middle, arrival],
    second,
    tint,
  } = lift;
  const sing = voices(line);
  const from = middle.t,
    to = arrival?.t ?? 4;
  const occupied = line.intersects('s', 0, to).some((n) => n.sourceRef);
  const anticipate = from - 0.5;
  const fade = lift.release === 'turn' ? 6.5 : 7;
  if (occupied) {
    sing('s2', anticipate, left.root + 2, from, 'Wu');
    sing('s2', from, middle.root + 4, to, 'ah', 0.47, 70);
  } else {
    sing('s', 0, left.root + 11, from, 'Wu', 0.56);
    sing('s', from, middle.root + 11, to === 4 ? to - 0.25 : to, 'ah');
    if (!arrival) {
      sing('s2', from, middle.root + 7, from + 1, 'du');
      sing('s2', to - 1, middle.root + 7, to - 0.25, 'da');
    } else sing('s2', from, middle.root + 7, to, 'ah');
  }
  const delayed = lift.entry && occupied;
  for (const d of ['a', 'a2'] as const) {
    const level = d === 'a' ? 0.48 : 0.34;
    if (d === 'a2' || !delayed) sing(d, 0, left.root + 7, from, 'Mm', level);
    sing(d, from, middle.root + 4, to === 4 ? to - 0.25 : to, 'oo', level);
  }
  if (!delayed) sing('t', 0, left.root + 4, from, 'Mm');
  sing('t', from, middle.root + (occupied ? 11 : 0), to === 4 ? to - 0.25 : to);
  if (arrival) {
    const land = arrival.root;
    for (const d of ['a', 'a2'] as const) sing(d, to, land + 4, fade, 'oo', d === 'a' ? 0.49 : 0.35);
    sing('t', to, land + (occupied ? 7 : 11), fade);
    if (occupied) {
      // Follow the high line down to its sustained third, inside its breaths.
      const fall = line
        .intersects('s', to, 8 - to)
        .find((n) => n.sourceRef && n.duration >= 0.5 && pc(n.midi! - land) === 3);
      const pivot = fall ? fall.start - line.start : to + 2;
      if (pivot > to + 1 && pivot < 7) {
        sing('s2', to, land + 11, pivot - 0.75, 'oe', 0.45, 69);
        sing('s2', pivot - 0.75, land + 9, pivot);
        sing('s2', pivot, land + 7, lift.release === 'walk' ? pivot + 1 : 7.25);
      }
    } else {
      sing('s', to, land + 11, fade, 'ah', 0.54);
      sing('s2', to, land + 7, fade - 0.75);
    }
  } else {
    const land = second.bass[0].midi!,
      change = to + tint!;
    sing('s', to, land + 7, fade + 0.25, 'Oh', 0.54);
    sing('s2', to, land + 2, change);
    sing('s2', change, land, fade);
    for (const d of ['a', 'a2', 't'] as const) {
      const degree = d === 't' ? 4 : 11;
      sing(d, to, land + degree, change, 'oo', d === 'a2' ? 0.34 : 0.48);
      sing(d, change, land + degree - 1, fade + 0.5, 'ah', d === 'a2' ? 0.36 : 0.5);
    }
  }
}
// Against moving text use two small blocks: seventh to seventh above a
// rising bass, then contrary thirds as major turns to minor over a pedal.
// Leave the release of the figure to one singer instead of doubling text.
function underText(line: Sketch, lift: Lift) {
  const {
    steps: [left, middle],
    second,
    reply,
    tint,
    melody,
    start,
  } = lift;
  if (!tint || melody.length < 4 || reply.length < 3) return;
  const sing = voices(line),
    turn = middle.t;
  const land = second.bass[0].midi!,
    change = 4 + tint;
  const running = reply.filter((n) => n.duration <= 0.25);
  const crest = melody.filter((n) => n.start >= start + turn && n.midi !== null).at(-1);
  const release = reply.at(-1)!;
  const close = release.start - start;
  sing('s', 0, left.root + 11, turn - 0.25, 'Wu', 0.56);
  sing('s', turn, middle.root + 11, 3, 'ah', 0.54);
  sing('a', 0, left.root + 7, turn - 0.25, 'Mm');
  sing('a', turn, middle.root + 7, 3.5);
  sing('t', 0, left.root + 4, turn - 0.25, 'Mm');
  sing('t', turn, middle.root + 4, 3);
  if (crest && crest.start === start + 3.5 && crest.duration <= 0.5) {
    sing('t', 3.5, middle.root, 4, 'da');
    const answer = lift.number > 0 ? 's2' : 'a2';
    const low = answer === 'a2';
    sing(answer, 3, middle.root + (low ? 0 : 7), 3.5, 'du');
    sing(answer, 3.5, middle.root + (low ? 2 : 9), 4, 'da');
  }
  sing('s', 4, land, change, 'Oh', 0.54, 66);
  sing('s', change, land + 3, 7, 'ah', 0.52);
  sing('a', 4, land + 7, change + 0.5);
  sing('a', change + 0.5, land + 10, 7.25);
  sing('t', 4, land + 4, change);
  sing('t', change, land + 3, 7.25);
  if (close >= 6.5 && close <= 7.25 && running.length >= 3 && release.duration >= 0.75) {
    sing('s2', close, land, close + 0.25, 'da');
    sing('s2', close + 0.25, land, 8, 'ah');
  }
}

// The same bass arrival may carry a sustained vowel or a new string of
// syllables. Give the latter a transparent low answer, the former a high
// turn with a delayed inner resolution. Use subdivisions of the actual
// last bass gesture, rejecting pickups that would straddle the barline.
function afterVowel(sing: Write, lift: Lift, land: number) {
  const { second, release, start, reply } = lift;
  const kicks = second.bass.map((n) => snap(n) - start).filter((t) => t >= 6 && t < 8);
  if (!kicks.length) return;
  const held = reply.length < 3;
  if (release === 'walk') {
    const t = kicks[0];
    if (t > 6 || !held) return;
    const colours = second.pitches.slice(-4);
    const descant = lift.extended && colours.filter((row) => includesTone(row, land + 4)).length >= 2;
    const d = descant ? 's2' : 's';
    if (descant) {
      // In a continuing phrase exchange the turn between the two singers.
      // The upper part walks out of the fifth to the third in the next
      // octave while the other one continues to answer the bass.
      sing('s', t - 0.5, land + 7, t, 'Du', 0.52);
      sing('s', t, land, t + 0.5, 'wa', 0.54, 71);
      sing('s', t + 0.5, land + 2, t + 1, 'ah', 0.54, 71);
      sing('s', t + 1, land + 4, 8, 'oo', 0.49, 73);
    }
    if (colours.filter((r) => includesTone(r, land + 7)).length >= 2) {
      const turn = land + 10;
      sing(d, t, land + 7, t + 0.5, 'Du', 0.53);
      sing(d, t + 0.5, turn, t + 1, 'wa', 0.55);
      sing(d, t + 1, land + 7, t + 1.5, 'du');
      sing(d, t + 1.5, land + 5, t + 2, 'wa');
    }
    sing('a', t - 0.5, land + 2, t + 0.5, 'Mm');
    sing('a', t + 0.5, land + 4, t + 1.5);
    sing('t', t + 0.5, land + 7, t + 1.25, 'dm');
    if (lift.number === 0) {
      sing('s2', t - 1, land + 4, t - 0.5, 'Du');
      sing('s2', t - 0.5, land + 7, t, 'wa');
      sing('s2', t, land + 4, t + 0.5, 'du');
    } else {
      sing('a2', t, land, t + 0.5, 'du');
      sing('a2', t + 0.5, land, t + 1.5, 'wa');
    }
  } else if (release === 'rebound') {
    const t = kicks[0];
    sing('t', t, land + 7, t + 0.5, 'dn');
    sing('t', t + 1, land, 8, 'da');
    if (lift.extended) {
      sing('a', t - 1, land + 4, t - 0.5, 'da');
      sing('a', t - 0.5, land + 2, t, 'du');
      sing('a2', t, land, t + 1, 'wa');
      sing('s', t, land + 7, t + 0.5, 'Du');
      sing('s', t + 0.5, land + 11, t + 1, 'wa');
      sing('s', t + 1, land, 8, 'ah', 0.55, 70);
      sing('s2', t + 0.25, land + 4, t + 0.5, 'du');
      sing('s2', t + 0.5, land + 7, 8, 'oo');
    } else if (lift.number) {
      sing('a', t - 0.5, land + 2, t, 'du');
      sing('a', t, land + 4, t + 1, 'wa');
      const end = reply.at(-1);
      if (end && end.duration >= 0.75 && end.start - start === t + 0.5) {
        sing('s2', t + 0.25, land + 7, t + 0.5, 'da');
        sing('s2', t + 0.5, land + 7, 8, 'ah');
      }
    }
  } else if (release === 'turn' && held) {
    const t = kicks[0];
    for (const d of ['s', 'a', 't'] as const) {
      const initial = land + (d === 'a' ? 4 : 7),
        final = land + (d === 'a' ? 7 : 0);
      sing(d, t, initial, t + 0.5, 'Du');
      sing(d, t + 0.5, final, t + 1.5, 'wa', 0.52, d === 's' ? 70 : d === 'a' ? 65 : 58);
    }
  } else if (release === 'turn') {
    sing('t', kicks.at(-1)!, land + 7, 7.25, 'dm');
    if (reply.length >= 5) {
      sing('s', 6.5, land + 7, 7, 'Du');
      sing('s', 7, land, 7.75, 'wa');
      sing('s', 7.75, land + 2, 8, 'ah', 0.46, 71);
    }
  }
}
function sustain(line: Sketch, lift: Lift) {
  const {
    steps: [left, middle, arrival],
    release,
    number,
    entry,
    melody,
  } = lift;
  if (!arrival || !melody.length || pc(melody[0].midi! - left.root) !== 4) return;
  const sing = voices(line),
    from = middle.t,
    to = arrival.t,
    land = arrival.root;
  const pickup = from - 0.5,
    handoff = release === 'turn',
    walk = release === 'walk';
  const echo = (entry || walk) && number > 0;
  const enlarged = lift.extended;
  const end = Math.min(to + 1.75, Math.max(5, melody[0].duration));
  const upper = left.root + 11;
  if (lift.consecutive) {
    sing('s', 0, left.root + 7, pickup / 2, 'Wu', 0.52, 72);
    sing('s', pickup / 2, left.root + 4, pickup, 'oo', 0.5, 70);
    sing('s2', 0, upper, pickup, 'oo', 0.48);
  } else sing('s', 0, upper, echo || lift.toChant ? from - 1 : enlarged ? pickup : from, 'Wu', 0.55);
  if (echo || enlarged) sing('s', pickup, enlarged ? middle.root : upper, from, 'du');
  sing('s', from, middle.root + 11, to - (lift.toChant ? 0.75 : 0.25), 'ah', 0.55);
  sing('a', 0, left.root + 7, from, 'Mm');
  sing('a', from, middle.root + 7, to);
  sing('a', to, land + (lift.toChant ? 7 : 4), end, 'oo', 0.52);
  sing('a2', entry && !number ? 0.5 : 0, left.root + 2, handoff || echo ? pickup : from, 'Mm', 0.4);
  // A single singer can keep the common ninth above the moving bass.
  sing('a2', from, middle.root + 4, to + 1.5, 'oo');
  if (!entry && release !== 'rebound') sing('t', handoff ? 0.5 : 0, left.root, from - 0.75, 'Mm');
  sing('t', from, handoff && number ? middle.root : middle.root + 2, to, 'oh');
  sing('t', to, land + ((walk && !number) || (entry && number) || enlarged ? 0 : 7), to + 1.25, 'oo');
  if (enlarged && !handoff) {
    sing('s', to, land + (walk ? 2 : 0), to + (walk ? 1.25 : 1), 'Oh', 0.54, 70);
    if (!walk) {
      sing('s', to + 1, land + 11, to + 1.5);
      sing('s', to + 1.5, land + 7, to + 2.25);
    }
  } else if (lift.toChant) {
    sing('s', to, land + 7, to + 0.5, 'Ah', 0.54, 76);
    sing('s2', to, land + 10, to + 1.5, 'oo', 0.51, 68);
  } else sing('s', to, land + 7, end, 'Oh', 0.54);
  if (handoff) {
    sing('s2', 0, upper, enlarged ? pickup : from, 'oo', 0.36);
    if (enlarged) sing('s2', pickup, middle.root + 7, from, 'du', 0.42);
  } else {
    if (!lift.consecutive && (entry || number))
      sing('s2', 0, left.root + 9, enlarged ? from : pickup, 'oo', 0.4);
    if (!enlarged || lift.consecutive)
      sing('s2', pickup, lift.consecutive ? middle.root + 7 : upper, from, 'du', 0.41);
  }
  sing('s2', from, middle.root + (lift.consecutive ? 9 : 7), to, 'ah', 0.4);
  if (!entry || number) sing('s2', to, land + (enlarged ? 7 : 4), to + 1, 'oo', 0.38);
  const chant = lift.reply.filter((n) => n.duration === 0.5 && n.midi !== null && pc(n.midi - land) === 3);
  if (lift.toChant && chant.length >= 2 && chant[1].start - chant[0].start === 0.5) {
    for (const n of chant) {
      const t = n.start - lift.start;
      sing('s2', t, land + 7, t + (n === chant.at(-1) ? 1 : 0.5), 'Du');
      sing('t', t, land + 3, t + 0.5, 'da');
      sing('t', t - 1, land + 3, t - 0.5, 'da');
    }
    sing('t', 7.25, land + 2, 7.75, 'Mm');
  } else afterVowel(sing, lift, land);
}

export function phraseLift(stage: Phrase, lift: Lift) {
  const line = stage.phrase(lift.start, 8, 'choir');
  if (!line) return false;
  if (lift.mode === 'opening') prelude(line, lift);
  else if (lift.mode === 'sustain') sustain(line, lift);
  else if (lift.mode === 'running' && lift.release === 'drop') underText(line, lift);
  return line.commit(9);
}
