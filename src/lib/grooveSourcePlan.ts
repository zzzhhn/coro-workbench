import { interpretSourceHarmony } from './harmonicPlan';
import { keyPitchNames } from './music';
import type { ChordEvent, NoteEvent, ScorePart, ScoreProject } from './types';

const EPS = 1e-6;
const pc = (n: number) => ((n % 12) + 12) % 12;
type Played = NoteEvent & { midi: number };
const played = (n: NoteEvent): n is Played => n.midi !== null && n.velocity > 0;
const kit = (p: ScorePart) => p.role === 'percussion' || p.clef === 'percussion' ||
  /^(?:drum\s*(?:set|kit|s)?|d\.\s*set|kit|架子鼓|鼓组)$/i.test(p.name.trim());

interface Span {
  start: number;
  end: number;
  key: string;
  root: number;
  quality: string;
  bass: number;
  core: number[];
  pcs: Set<number>;
}

// Intervals above the root for the plan's qualities.
const QUALITY: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7],
  '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], mMaj7: [0, 3, 7, 11], m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9], '7sus4': [0, 5, 7, 10], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9],
};
const thirdOf = (quality: string) => QUALITY[quality]?.find((i) => i >= 2 && i <= 5);

/** Name the chord the singers receive. A printed colour added to a triad
 * changes its symbol (Ab with a held G is Abmaj7), so the chord line above
 * the arrangement does not claim a plainer chord than the voices sing. */
function spell(root: number, quality: string, pcs: Set<number>): string {
  const has = (i: number) => pcs.has(pc(root + i));
  const third = thirdOf(quality);
  if (third === 4) {
    if (has(10)) return '7';
    if (has(11)) return 'maj7';
    if (has(9)) return '6';
    return has(2) ? 'add9' : '';
  }
  if (third === 3 && !has(6)) {
    if (has(10)) return 'm7';
    if (has(11)) return 'mMaj7';
    if (has(9)) return 'm6';
    return has(2) ? 'm(add9)' : 'm';
  }
  return quality;
}

// Respell every root in the key's accidentals so a bar-level fallback never
// prints C# beside planned Db chords in a flat key.
function respell(symbol: string, names: readonly string[]) {
  const steps: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return symbol.replace(/(^|\/)([A-G])([#b]?)/g, (_m, prefix: string, step: string, accidental: string) =>
    prefix + names[pc(steps[step] + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0))]);
}

function clipFallback(fallback: ChordEvent[], start: number, end: number) {
  return fallback.flatMap((chord) => {
    const from = Math.max(start, chord.start);
    const to = Math.min(end, chord.start + chord.duration);
    return to > from + EPS ? [{ ...chord, start: from, duration: to - from }] : [];
  });
}

/** Replace bar-level guesses with the source-harmony plan where it is
 * supported. Sustained printed colours are added only when they are a
 * sixth, seventh or ninth above the root and never a semitone from a core tone. */
export function sourcePlanChords(source: ScoreProject, fallback: ChordEvent[], leadId: string): ChordEvent[] {
  if (source.chords.length) return fallback;
  const NAMES = keyPitchNames(source.key);
  const finish = (chords: ChordEvent[]) => chords.reduce<ChordEvent[]>((merged, raw) => {
    const chord = { ...raw, symbol: respell(raw.symbol, NAMES) };
    const last = merged.at(-1);
    // The same printed symbol twice in a row is one chord on the page and one
    // vowel for the singers; keep the tones of the longer half.
    if (last && Math.abs(last.start + last.duration - chord.start) < EPS && last.symbol === chord.symbol) {
      if (chord.duration > last.duration) last.pitches = chord.pitches;
      last.duration += chord.duration;
    } else merged.push(chord);
    return merged;
  }, []);
  let plan: ReturnType<typeof interpretSourceHarmony>;
  try {
    plan = interpretSourceHarmony(source, leadId);
  } catch {
    return finish(fallback);
  }
  const sustained = source.parts.filter((part) => part.id !== leadId && !kit(part))
    .flatMap((part) => part.notes.filter(played).filter((note) => note.duration >= 1 - EPS));
  const spans: Span[] = [];
  for (const decision of [...plan.decisions].sort((a, b) => a.start - b.start)) {
    const chord = decision.selected;
    if (!chord) continue;
    const key = `${chord.root}:${chord.quality}:${decision.bass}`;
    const last = spans.at(-1);
    const pcs = [...chord.allowed, ...chord.colors];
    if (last && last.key === key && Math.abs(last.end - decision.start) < EPS) {
      last.end = decision.start + decision.duration;
      pcs.forEach((p) => last.pcs.add(p));
    } else {
      spans.push({ start: decision.start, end: decision.start + decision.duration, key, root: chord.root,
        quality: chord.quality, bass: decision.bass, core: chord.core, pcs: new Set(pcs) });
    }
  }
  for (const span of spans) {
    const held = new Map<number, number>();
    for (const note of sustained) {
      const from = Math.max(span.start, note.start);
      const to = Math.min(span.end, note.start + note.duration);
      if (to > from + EPS) held.set(pc(note.midi), (held.get(pc(note.midi)) ?? 0) + to - from);
    }
    for (const [pitch, length] of held) {
      const interval = pc(pitch - span.root);
      if (span.pcs.has(pitch) || length < (span.end - span.start) / 2 - EPS) continue;
      if (![2, 9, 10, 11].includes(interval) || span.core.some((tone) => pc(pitch - tone) === 1)) continue;
      span.pcs.add(pitch);
    }
  }
  const total = source.measures * source.timeSignature[0] * 4 / source.timeSignature[1];
  const result: ChordEvent[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor + EPS) result.push(...clipFallback(fallback, cursor, span.start));
    result.push({
      start: span.start,
      duration: span.end - span.start,
      symbol: NAMES[span.root] + spell(span.root, span.quality, span.pcs) + (span.bass === span.root ? '' : `/${NAMES[span.bass]}`),
      pitches: [...span.pcs].map((pitch) => 48 + span.root + pc(pitch - span.root)).sort((a, b) => a - b),
    });
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < total - EPS) result.push(...clipFallback(fallback, cursor, total));
  return finish(result);
}
