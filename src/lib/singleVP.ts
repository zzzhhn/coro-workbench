import type { NoteEvent } from './types';

const epsilon = 1e-6;
const equal = (a: number, b: number) => Math.abs(a - b) < epsilon;
const end = (n: NoteEvent) => n.start + n.duration;
const hat = (n: NoteEvent) => [42, 44, 46].includes(n.midi ?? -1);
const sounds = (n: NoteEvent) => n.midi !== null && n.velocity > 0;

function compatible(notes: readonly NoteEvent[], gap: number) {
  let previous = -Infinity,
    release = -Infinity;
  for (const n of notes) {
    if (
      !Number.isFinite(n.start) ||
      !Number.isFinite(n.duration) ||
      n.start < 0 ||
      n.duration <= 0 ||
      n.start < release - epsilon
    )
      return false;
    release = end(n);
    if (sounds(n)) {
      if (n.start < previous + gap - epsilon) return false;
      previous = n.start;
    }
  }
  return true;
}

function completeRoll(ornaments: readonly NoteEvent[], beat: number) {
  const first = ornaments[0]?.sourceTuplet;
  return (
    first &&
    first.actual === 3 &&
    first.normal === 2 &&
    first.count === ornaments.length &&
    equal(ornaments[0].start, beat) &&
    equal(end(ornaments[ornaments.length - 1]), beat + 1) &&
    ornaments.every(
      ({ sourceTuplet: t, start }, i) =>
        t?.group === first.group &&
        t.index === i &&
        t.actual === 3 &&
        t.normal === 2 &&
        t.count === first.count &&
        (!i || equal(end(ornaments[i - 1]), start)),
    )
  );
}

// Give back an eighth rest when the added hats have filled an entire
// phrase. Six seconds is an arranging preference, not a physiological
// limit. Leave hard passages intact if there is no optional brush.
function leaveAir(line: NoteEvent[], main: readonly NoteEvent[], bpm: number) {
  const original = new Map(main.map((n) => [n.start, n]));
  const limit = (bpm * 6) / 60;
  const cut = new Set<NoteEvent>();
  let since = -Infinity,
    phraseStart = 0,
    recent = -1,
    infill = -1;
  for (let i = 0; i < line.length; i++) {
    const n = line[i];
    if (!sounds(n)) continue;
    if (i === 0 || n.start - since >= 0.5 - epsilon) {
      phraseStart = n.start;
      recent = infill = -1;
    }
    since = end(n);
    const was = original.get(n.start);
    if (
      n !== was &&
      hat(n) &&
      !n.sourceTuplet &&
      n.duration >= 0.5 - epsilon &&
      n.articulation !== 'accent' &&
      was?.articulation !== 'accent'
    ) {
      recent = i;
      if (!original.has(n.start)) infill = i;
    }
    const boundary = line[i + 1];
    if (!boundary || !sounds(boundary) || boundary.start - since >= 0.5 - epsilon) continue;
    if (end(boundary) - phraseStart > limit + epsilon && recent >= 0) {
      const j = infill >= 0 && line[infill].start >= phraseStart + limit * 0.55 ? infill : recent;
      cut.add(line[j]);
      phraseStart = end(line[j]);
      if (infill <= j) infill = -1;
      if (recent <= j) recent = -1;
    }
  }
  return line.filter((n) => !cut.has(n));
}

/**
 * Audition a reduction of two written VP lines in quarter-note units. The
 * first line owns the groove. Trade hats for colour, or take a complete
 * triplet cell, keeping every kick/snare on its original attack. A minimum
 * interval is a screening rule for added strokes, not proof of playability.
 */
export function singleVP(
  main: readonly NoteEvent[],
  colour: readonly NoteEvent[],
  bpm: number,
  minIntervalMs = 175,
): NoteEvent[] {
  if (
    !Number.isFinite(bpm) ||
    bpm <= 0 ||
    !Number.isFinite(minIntervalMs) ||
    minIntervalMs < 0 ||
    !compatible(main, 0) ||
    !compatible(colour, 0)
  ) {
    throw new Error('请先核对两条口技的单声部时值和速度。');
  }
  const gap = (minIntervalMs * bpm) / 60000;
  const result: NoteEvent[] = [];
  let a = 0,
    b = 0;
  while (a < main.length || b < colour.length) {
    const beat = Math.floor(Math.min(main[a]?.start ?? Infinity, colour[b]?.start ?? Infinity) + epsilon);
    const ia = a,
      ib = b;
    while (a < main.length && main[a].start < beat + 1 - epsilon) a++;
    while (b < colour.length && colour[b].start < beat + 1 - epsilon) b++;
    const base = main.slice(ia, a),
      extras = colour.slice(ib, b);
    if (
      !extras.length ||
      base.some((n) => n.sourceTuplet || end(n) > beat + 1 + epsilon || n.midi === null)
    ) {
      result.push(...base);
      continue;
    }
    // Honour the written rests and measure the spacing to the actual
    // strokes on either side, even with a short rest on the beat.
    let left = result.length,
      right = a;
    while (left > 0 && !sounds(result[--left])) continue;
    while (right < main.length && !sounds(main[right++])) continue;
    const fits = (notes: NoteEvent[]) =>
      compatible([...result.slice(left), ...notes, ...main.slice(a, right)], gap);
    if (completeRoll(extras, beat)) {
      const anchors = base.filter((n) => !hat(n));
      // Never lower a written rest to an audible stroke except where an
      // independently written anchor already occupies that precise instant.
      if (anchors.every((n) => extras.some((o) => equal(n.start, o.start)))) {
        const roll = extras.map((o) => {
          const n = anchors.find((v) => equal(v.start, o.start));
          return n ? { ...n, duration: o.duration, sourceTuplet: o.sourceTuplet } : o;
        });
        if (fits(roll) && roll.some(sounds)) {
          result.push(...roll);
          continue;
        }
      }
      result.push(...base);
      continue;
    }
    let current = base;
    for (const extra of extras) {
      // A beat boundary is not an attack. fits() checks the next real
      // stroke and any written rests, even when the pickup rings past it.
      if (extra.sourceTuplet || !sounds(extra)) continue;
      const i = current.findIndex((n) => equal(n.start, extra.start));
      if (i >= 0 && !hat(current[i])) continue;
      const proposal =
        i < 0
          ? [...current, extra].sort((l, r) => l.start - r.start)
          : current.map((n, j) => (j === i ? { ...extra, duration: n.duration } : n));
      if (fits(proposal)) current = proposal;
    }
    result.push(...current);
  }
  return leaveAir(result, main, bpm);
}
