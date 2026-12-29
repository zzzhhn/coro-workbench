import { pc, type Colour } from './recordingColours';
import type { ChordEvent } from './types';

type Cell = NonNullable<Colour['piano']>['keys'][number];

/** A root or inversion under two guide tones is enough to carry a
 * piano phrase. Keep the third/suspension and its characteristic sixth
 * or seventh; the fifth is useful when it completes a plain triad. */
export function interludeTones(pitches: number[], bottom: number) {
  const root = pitches[0];
  const priority = (m: number) => [3, 4, 5, 10, 11, 9, 0, 7, 2, 6, 8, 1].indexOf(pc(m - root));
  return [...new Set(pitches.map(pc))]
    .filter((p) => p !== pc(bottom))
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 2);
}

// Track a struck key in its own register before reducing octaves. The
// loud first frame of a passing note is not a reason to hold it all bar.
function salience(cells: Cell[], pitch: number) {
  const weight = cells.map((row) => row.filter(([m]) => pc(m) === pc(pitch)));
  const support = (items: Cell[]) =>
    items.reduce((s, r) => s + Math.min(1, Math.max(0, ...r.map(([, w]) => w)) / 50), 0);
  const strokes = weight.flat().filter(([, w, ms]) => ms != null && w >= 24);
  const played = weight.filter((row) => row.length > 0).length;
  return {
    body: support(weight),
    played,
    hits: strokes.length,
    attack: Math.max(0, ...strokes.map(([, w]) => w)),
    low: support(weight.map((row) => row.filter(([m]) => m < 60))),
    high: support(weight.map((row) => row.filter(([m]) => m >= 60))),
  };
}

/** Rank ringing keys against the chord estimate. Return sounding pitch
 * classes for the choir, before transposition and without the bass line. */
export function pianoVoicing(chord: ChordEvent, cells: Cell[], bass: number[], melody: number[]) {
  const root = chord.pitches[0];
  const chordTones = new Set(chord.pitches.map((m) => pc(m - root)));
  const minor = chordTones.has(3),
    major = chordTones.has(4);
  const suspended = chordTones.has(5) && !minor && !major;
  const stats = Array.from({ length: 12 }, (_, d) => salience(cells, root + d));
  const rooted = bass.length === 1 && pc(bass[0] - root) === 0;
  const motion = new Set(melody.map(pc)).size;
  // The ninth in the bass turns the root and fifth above it into a
  // seventh and a suspension. If the singer outlines that resolution,
  // leave the passing major seventh to the solo. A real key outranks it.
  if (
    major &&
    chordTones.has(2) &&
    chordTones.has(7) &&
    chordTones.has(11) &&
    bass.length === 1 &&
    pc(bass[0] - root) === 2 &&
    stats[2].hits &&
    stats[11].body < 1 &&
    !stats[11].hits &&
    stats[7].hits &&
    [0, 7].every((d) => melody.some((m) => pc(m - root) === d))
  )
    return [pc(root), pc(root + 7)];
  // A sustained pedal can hide a new upper structure from the chord
  // tracker. A fourth and a seventh struck in two registers together are
  // stronger evidence than the trailing fifth. A lone overtone isn't.
  if (suspended && rooted) {
    for (const cell of cells) {
      const struck = (d: number, min: number) =>
        cell.filter(([m, w, on]) => pc(m - root) === d && on != null && w >= min);
      if (!struck(5, 45).length || struck(10, 24).length < 2 || !struck(10, 40).length) continue;
      const answer = [5, 10];
      if (struck(2, 40).length && melody.some((m) => pc(m - root) === 2)) answer.push(2);
      return answer.map((d) => pc(root + d));
    }
  }
  const sixth = minor && chordTones.has(9);
  const ranked: { tone: number; priority: number }[] = [];
  for (const [d, s] of stats.entries()) {
    const tone = pc(root + d);
    if (bass.some((m) => pc(m) === tone)) continue;
    const written = chordTones.has(d);
    const lead = melody.some((m) => pc(m) === tone);
    const guide = written && [0, 3, 4, 10].includes(d);
    const strong = s.played >= 2 && (s.body >= 1.65 || s.attack >= 60);
    let take = written;
    if (written) {
      if (d === 2) {
        take = strong && (!major || (s.low >= 1.5 && s.attack >= 48)) && (!minor || (lead && s.high >= 1.5));
        if (sixth && strong && (s.hits || s.played >= 3)) take = true;
        if (major && chordTones.has(11)) {
          if (rooted && motion >= 2 && !lead) take = false;
          if (!melody.length && s.high >= 2.5 && s.attack >= 45) take = true;
        }
        if (major && !chordTones.has(11) && rooted && lead && strong) take = true;
      }
      if (d === 5 && suspended) take = s.body >= 0.75 || s.attack > 40;
      if (d === 7 && (suspended || chordTones.has(9))) take = s.body >= 1.8 && s.played > 1;
      if (d === 7 && sixth && melody.length && (stats[9].attack >= 45 || chordTones.has(2))) take = false;
      if (d === 7 && ((suspended && chordTones.has(10)) || (major && chordTones.has(10) && s.body < 0.5)))
        take = false;
      if (
        d === 7 &&
        suspended &&
        !stats[1].hits &&
        bass.some((m) => pc(m - root) === 10) &&
        s.hits &&
        s.played >= 2
      )
        take = true;
      if (d === 7 && major && chordTones.has(11) && s.body < 1 && lead) take = false;
      if (d === 9) take = strong && (lead || s.high > 0.8 || s.attack >= 50);
      if (d === 11) take = strong || s.attack >= 45 || (lead && s.body >= 0.65);
    } else if (suspended && d === 3 && lead && s.low >= 1 && s.attack >= 40) {
      take = true;
    } else if (strong && s.hits && (s.body >= 2 || s.attack >= 55)) {
      // Inner suspensions and colour changes heard across a sustained
      // label. Never let one bright harmonic flip a major/minor third.
      take =
        ((minor && [2, 5, 9, 11].includes(d)) ||
          (major && [6, 9].includes(d)) ||
          (suspended && [1, 10].includes(d))) &&
        (s.high > 0.6 || s.low >= 2);
    }
    // Under a minor third, a continuing scale second can be the decaying
    // top of the last chord. Don't promote it into a second sustained
    // vowel a semitone away. Keep written minor ninths and the sung line.
    if (!written && minor && d === 2 && !lead) take = false;
    if (take)
      ranked.push({
        tone,
        priority: (guide ? 4 : written ? 1 : 0) + s.body + 0.5 * s.hits + (s.low > 0.8 ? 0.4 : 0),
      });
  }
  return ranked
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 4)
    .map((r) => r.tone);
}
