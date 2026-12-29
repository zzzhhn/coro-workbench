import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { currentColours, ends, pc, includesTone, near, type Colour } from './recordingColours';
import { singChords, type SectionChord } from './sectionChords';
import { pairedStrums } from './sectionUnison';

type Gesture = Colour & { strum: NonNullable<Colour['strum']> };
type Pitch = NoteEvent & { midi: number };

function playable(b: Colour): b is Gesture {
  const s = b.strum;
  return (
    s?.version === 'strum-attacks-1' &&
    Array.isArray(s.chroma) &&
    s.chroma.length === 12 &&
    s.chroma.every((n) => Number.isInteger(n) && n >= 0 && n <= 100) &&
    Math.max(...s.chroma) === 100 &&
    Array.isArray(s.offsets) &&
    s.offsets.length >= 3 &&
    s.offsets.length <= 8 &&
    s.offsets.every(
      (x, i) => Number.isInteger(x * 4) && x >= 0 && x < 4 && (!i || x - s.offsets[i - 1] >= 0.5),
    ) &&
    s.offsets.filter((t) => !Number.isInteger(t)).length >= 2 &&
    !!b.chords.length &&
    b.chords.every((c) => c.pitches.length >= 3)
  );
}

export function recurringStrums(p: ScoreProject, bass: ScorePart) {
  const bars = [...currentColours(p, bass).values()].filter(playable);
  return bars.filter((b) =>
    bars.some(
      (r) =>
        r !== b &&
        Math.abs(r.start - b.start) <= 12 &&
        r.strum.offsets.filter((x) => b.strum.offsets.includes(x)).length >= 3,
    ),
  );
}

/** Bass keeps the repeated low pulse. When it comes from the bottom
 * string of a chord, offer the middle anticipation to that singer. A
 * separate electric or upright bass keeps its own harmonic movement. */
export function strumBass(
  p: ScoreProject,
  bass: ScorePart,
  line: Pitch[],
  shift: number,
  [lo, hi]: readonly [number, number],
  strums: Map<number, number>,
) {
  const bars = recurringStrums(p, bass);
  const kit = p.parts
    .filter((v) => v.role === 'percussion' && v.roleSource !== 'manual' && !v.muted && v.volume > 0)
    .flatMap((v) => v.notes.filter((n) => n.midi === 36 && n.origin === 'transcribed' && n.velocity >= 0.45));
  let count = 0;
  for (const b of bars) {
    const t = b.start,
      c = b.chords[0];
    const here = b.bass.filter((n) => n.start >= t - 0.125 && n.start < t + 3.875 && n.midi != null);
    const string =
      here.length >= 2 && here.every((n) => n.id.startsWith('low-') && pc(n.midi! - c.pitches[0]) === 0);
    const kicks = kit.filter((n) => n.start >= t && n.start < t + 4);
    const pulse = [0, 1, 2, 3];
    const landing = (k: number) =>
      here.find((n) => Math.abs(n.start - t - k) <= 0.125 && n.duration >= 0.375);
    const head = landing(0) ?? landing(1);
    if (!head || b.strum.offsets.length < 4) continue;
    const root = pc(head.midi!);
    if (!includesTone(c.pitches, root) || b.chords.some((q) => q.start > t && q.start % 2)) continue;
    const strong = pulse.filter((k) => kicks.some((n) => n.start === t + k));
    const regular = strong.length >= 3 && here.every((n) => n.duration <= 1.5 || pc(n.midi!) === root);
    const middle = b.strum.offsets.find((x) => x < 2 && x >= 1.5);
    if (string && (b.chords.length !== 1 || !middle || !landing(1) || !landing(3))) continue;
    if (!string && (!regular || here.length < 2 || (!landing(1) && !landing(3)))) continue;
    if (!landing(0) && !(strong.includes(0) && b.strum.offsets.includes(0) && b.strum.chroma[root] >= 30))
      continue;
    // A very quiet bass playing only backbeats under the guitar should
    // not become four attacks. Nor should a walking line lose its steps.
    if (
      !string &&
      (here.some((n) => n.duration > 0.5 && Math.abs(n.start - Math.round(n.start)) > 0.125) ||
        new Set(here.filter((n) => n.duration >= 0.5).map((n) => pc(n.midi!))).size > 2)
    )
      continue;
    const rhythm = string ? [0, 1, middle!, 3] : pulse;
    const fifth =
      string && includesTone(c.pitches, root + 7) && bars.some((r) => r !== b && Math.abs(t - r.start) <= 8);
    const row = rhythm.map((at, j) => {
      const tone = string ? root + (j === 2 && fifth ? 7 : 0) : (landing(j)?.midi ?? root);
      const duration = (rhythm[j + 1] ?? 4) - at;
      return {
        id: 'pluck-b-' + (t + at),
        start: t + at,
        duration,
        midi: near(pc(tone + shift), (lo + hi) / 2),
        velocity: j === 0 ? 0.73 : j === 2 ? 0.66 : 0.59,
        origin: 'arranged' as const,
      };
    });
    if (row.some((n) => n.midi < lo || n.midi > hi)) continue;
    const a = line.findIndex((n) => n.start >= t - 0.125),
      z = line.findIndex((n) => n.start >= t + 3.875);
    if (a < 0 || z === a) continue;
    if (a > 0 && ends(line[a - 1]) > t) line[a - 1].duration = t - line[a - 1].start;
    line.splice(a, (z < 0 ? line.length : z) - a, ...row);
    if (string) for (const [j, n] of row.entries()) strums.set(n.start, j === 2 && fifth ? 7 : 0);
    count++;
  }
  return count;
}

// The low string may mask the third or seventh in the mixed stem. Borrow
// a colour from an earlier clear statement only if this strum contains it.
function shell(b: Gesture, bars: Gesture[], root: number, pitches: number[]) {
  const tones = new Set(pitches.map(pc));
  const has = (n: number) => tones.has(pc(root + n));
  const weight = (n: number) => b.strum.chroma[pc(root + n)];
  const families = bars.filter(
    (a) =>
      a !== b &&
      a.chords.length === 1 &&
      pc(a.chords[0].pitches[0] - root) === 0 &&
      [3, 4, 6, 7].every((i) => has(i) === includesTone(a.chords[0].pitches, root + i)),
  );
  const heard = (n: number) =>
    weight(n) >= 10 && families.filter((a) => includesTone(a.chords[0].pitches, root + n)).length >= 2;
  const add = (n: number) => tones.add(pc(root + n));
  if (has(3) && has(7)) {
    if (!has(9) && !has(10)) {
      if (heard(9) && weight(9) > weight(10)) add(9);
      else if (heard(10)) add(10);
    }
    if (
      (heard(2) ||
        (weight(2) >= 8 &&
          families.filter((r) => includesTone(r.chords[0].pitches, root + 2)).length >= 3)) &&
      (has(9) || has(10))
    )
      add(2);
    // A sparse shell can leave the fifth to the low singer. Keep a ninth
    // sounding in the top, rather than reinforce an absent guitar string.
    if (has(2) && has(10) && weight(7) < 6 && pitches.length === 3) tones.delete(pc(root + 7));
  } else if (has(4) && has(7)) {
    if (heard(10)) add(10);
    if (heard(11) && !has(10)) add(11);
    if (heard(9) && has(10)) add(9);
    if (has(10) && has(9) && weight(2) >= 8) add(2);
  } else if (has(3) && has(6) && heard(9)) add(9);
  return [...tones].sort((x, y) => weight(y - root) - weight(x - root));
}

// Make space for the lower harmony one connected figure at a time. A
// pickup belongs to the same register as the pulses on either side of it.
function lowerStrums(bass: ScorePart, floor: number) {
  const notes = bass.notes.filter((n): n is Pitch => n.midi != null && n.velocity > 0);
  const movable = (n: Pitch) => n.origin === 'arranged' && n.id.startsWith('pluck-b-') &&
    !n.sourceRef && !n.tieTo && !n.slurTo && !n.sourceTuplet && n.midi - 12 >= floor;
  for (let i = 0; i < notes.length; i++) {
    if (!movable(notes[i])) continue;
    const first = i;
    while (i + 1 < notes.length && movable(notes[i + 1]) && notes[i + 1].start - ends(notes[i]) < 1) i++;
    const before = notes[first - 1], after = notes[i + 1];
    if (before && (before.tieTo || before.slurTo ||
      (notes[first].start - ends(before) < 1 && Math.abs(before.midi - (notes[first].midi - 12)) > 7))) continue;
    if (after && after.start - ends(notes[i]) < 1 && Math.abs(after.midi - (notes[i].midi - 12)) > 7) continue;
    for (let j = first; j <= i; j++) notes[j].midi -= 12;
  }
}

export function strumChoir(source: ScoreProject, p: ScoreProject) {
  const options = p.arrangement!.options;
  if (options.recordingFeel !== 'strummed' || options.vocalSplit || options.engine !== 'groove') return;
  const original = source.parts.find((v) => v.id === options.bassPartId);
  const bass = p.parts.find((v) => v.id === 'voice-b');
  if (!original || !bass?.notes.some((n) => n.id.startsWith('pluck-b-'))) return;
  const bars = recurringStrums(source, original),
    slots: SectionChord[] = [];
  const paired = pairedStrums(options);
  if (options.ensemble?.Bar) lowerStrums(bass, options.ensemble.ranges?.B?.[0] ?? bass.range![0]);
  for (const b of bars) {
    const t = b.start;
    if (b.strum.offsets.length < 4) continue;
    for (const c of b.chords) {
      const start = Math.max(t, c.start),
        end = Math.min(t + 4, ends(c));
      const attacks = b.strum.offsets
        .map((x) => t + x)
        .filter((x) => x >= start && x < end && !Number.isInteger(x));
      if (!attacks.length) continue;
      const notes = bass.notes.filter((n) => n.start >= start && n.start < end && n.midi != null);
      const rhythm = attacks.filter((x) => !notes.some((n) => n.start === x));
      if (!rhythm.length) continue;
      const tones = shell(b, bars, c.pitches[0], c.pitches).map((m) => pc(m + options.transpose));
      const floor = notes.find((n) => Math.abs(n.start - start) <= 0.25);
      // In an extended chord the colour tones can share three
      // desks. Leave a quiet perfect fifth to the bass only when that
      // singer already has it. Never omit an altered or prominent fifth.
      const shellTones = tones.filter((m) => floor?.midi == null || m !== pc(floor.midi));
      const base = c.pitches[0];
      const omitFifth = paired && c.pitches.length >= 5 && shellTones.length > 3 &&
        notes.some(n => pc(n.midi! - base - options.transpose) === 7) && b.strum.chroma[pc(base + 7)] < 10;
      const others = omitFifth ? shellTones.filter(m => pc(m - options.transpose - base) !== 7) : shellTones;
      const downstroke =
        start === t && floor?.start === t && b.strum.offsets.includes(0)
          ? others.filter((m) =>
              b.pitches.slice(0, 2).every((row) => includesTone(row, m - options.transpose)),
            )
          : undefined;
      const [lo, hi] = options.ensemble?.ranges?.Bar ?? [43, 60];
      const root = near(pc(c.pitches[0] + options.transpose), 52);
      const bottom = Math.max(lo, ...notes.map(n => n.midi! + 3));
      const baritone = options.ensemble?.Bar && root >= bottom && root <= hi ? root : undefined;
      slots.push({ start, end, tones: others, rhythm, downstroke, baritone, paired });
    }
  }
  if (singChords(p, slots, undefined, source))
    p.arrangement!.report.changes.push(
      '合唱接住重复拨弦的弱拍，Bass 已经唱的提前音让开，保留分轨中的独立答句。',
    );
}
