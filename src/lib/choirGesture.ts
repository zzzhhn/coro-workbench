import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import { byStart, ends, near } from './recordingColours';

export type Span = { start: number; end: number };
export type Desk = 's' | 's2' | 'a' | 'a2' | 't' | 'b';
export const desks: Desk[] = ['s', 's2', 'a', 'a2', 't', 'b'];
export type Phrase = ReturnType<typeof choirGesture>;
const eps = 1e-6;
export const touching = (n: NoteEvent, a: number, b: number) => n.start < b - eps && ends(n) > a + eps;
const free = (n: NoteEvent) =>
  n.origin === 'arranged' &&
  !n.sourceRef &&
  !n.retainedLeadEvent &&
  !n.tieTo &&
  !n.slurTo &&
  !n.ornament &&
  !n.graceBefore?.length &&
  !n.sourceTuplet &&
  /^(?:groove-|voice-[as]2-|section-|chop-|upper-|answer-line-|cue-[SA]-)/.test(n.id);

/** Write a whole response at once. Melody, measured harmonies and edited
 * syllables stay in place. The range belongs to the singer, not the chord. */
export function choirGesture(p: ScoreProject, reserved: Span[]) {
  const { options } = p.arrangement!;
  const { seconds } = scoreClock(p);
  const limit = phraseLimitSeconds(options.difficulty);
  const parts = Object.fromEntries(
    desks.map((d) => [d, p.parts.find((v) => v.id === 'voice-' + d)]),
  ) as Record<Desk, ScorePart>;
  const range = (d: Desk) =>
    options.ensemble?.ranges?.[d[0].toUpperCase() as 'S' | 'A' | 'T' | 'B'] ?? parts[d]?.range;
  const fit = (d: Desk, m: number, center: number) => {
    const r = range(d);
    if (!r) return;
    const pitch = near(m + options.transpose, center + options.transpose);
    return [pitch, pitch - 12, pitch + 12].find((k) => k >= r[0] && k <= r[1]);
  };
  const available = (a: number, b: number) =>
    !reserved.some((r) => r.start < b && r.end > a) &&
    !p.arrangement!.locks?.some((lock) => (lock.first - 1) * 4 < b && lock.last * 4 > a);
  const usable = desks.every((d) => parts[d]?.role === (d === 'b' ? 'bass' : 'harmony') && range(d));
  const phrase = (start: number, length: number, name: string, replace: Desk[] = desks.slice(0, -1)) => {
    const stop = start + length;
    if (!usable || start < 0 || stop > p.measures * 4 || !available(start, stop)) return;
    const keep = new Map<Desk, NoteEvent[]>();
    const written = new Map<NoteEvent, Desk>();
    for (const d of desks) {
      const part = parts[d];
      const bound = new Set(part.notes.flatMap((n) => [n.tieTo, n.slurTo]));
      const replaceable = part.notes.filter(
        (n) =>
          replace.includes(d) &&
          touching(n, start, stop) &&
          free(n) &&
          !bound.has(n.id) &&
          n.start >= start &&
          ends(n) <= stop + eps,
      );
      keep.set(
        d,
        part.notes.filter((n) => !replaceable.includes(n)),
      );
    }
    const intersects = (d: Desk, t: number, duration: number) =>
      keep.get(d)!.filter((n) => touching(n, start + t, start + t + duration));
    const put = (
      d: Desk,
      t: number,
      m: number | undefined,
      duration: number,
      lyric = 'oo',
      velocity = 0.48,
      spoken = false,
    ) => {
      if (
        m === undefined ||
        !Number.isInteger(m) ||
        !Number.isFinite(duration) ||
        !Number.isFinite(t) ||
        t < 0 ||
        t + duration > length + eps ||
        duration < 0.25 ||
        intersects(d, t, duration).length
      )
        return false;
      const r = range(d)!;
      if (m < r[0] || m > r[1]) return false;
      const rank = desks.indexOf(d);
      for (const [j, other] of desks.entries()) {
        if (spoken || j === rank) continue;
        if (
          intersects(other, t, duration).some(
            (n) => hasPitch(n) && ((j - rank) * (m - n.midi) < 0 || Math.abs(n.midi - m) === 1),
          )
        )
          return false;
      }
      const note: NoteEvent = {
        id: name + '-' + d + '-' + (start + t),
        midi: m,
        start: start + t,
        duration,
        origin: 'arranged',
        velocity,
        lyric,
        vocalTask: d.startsWith('s') ? 'upper-answer' : 'inner-pulse',
        ...(spoken ? { vocalDelivery: 'spoken' } : {}),
      };
      keep.get(d)!.push(note);
      written.set(note, d);
      return true;
    };
    const commit = (min: number) => {
      if (written.size < min || new Set([...written.keys()].map((n) => n.id)).size !== written.size)
        return false;
      const ids = new Set([...written.keys()].map((n) => n.id));
      if (p.parts.some((v) => v.notes.some((n) => ids.has(n.id)))) return false;
      for (const [d, line] of keep) {
        line.sort(byStart);
        if (!replace.includes(d) && !line.some((n) => written.has(n))) continue;
        const notes = line.filter((n) => n.midi !== null && n.velocity > 0);
        for (let j = 1; j < notes.length; j++) {
          const l = notes[j - 1],
            r = notes[j];
          if (r.start < start || ends(l) > stop) continue;
          const gap = r.start - ends(l);
          if (gap < -eps || awkwardVocalLeap(parts[d], l, r, gap, seconds(r.start) - seconds(ends(l)), 4))
            return false;
        }
        // A held vowel may join a neighbouring phrase through the barline.
        // Open the cheapest true breath on *new* material; all attacks and
        // both old boundaries remain fixed. Decline if it cannot be sung.
        const air = Math.ceil((MIN_BREATH_SECONDS * p.tempo) / 15) / 4;
        for (;;) {
          const span = vocalPhrases(notes, seconds).find(
            (x) => x.start < stop && x.end > start && seconds(x.end) - seconds(x.start) > limit + eps,
          );
          if (!span) break;
          let chosen: NoteEvent | undefined,
            shorten = Infinity;
          for (let i = span.first; i < span.last; i++) {
            const n = notes[i],
              cut = ends(n) + air - notes[i + 1].start;
            if (
              !written.has(n) ||
              cut < eps ||
              n.duration - cut < 0.5 ||
              seconds(ends(n) - cut) - seconds(span.start) > limit + eps
            )
              continue;
            if (cut <= shorten) {
              chosen = n;
              shorten = cut;
            }
          }
          if (!chosen) return false;
          chosen.duration -= shorten;
        }
      }
      for (const [d, notes] of keep)
        if (replace.includes(d) || notes.some((n) => written.has(n))) parts[d].notes = notes;
      return true;
    };
    return { put, intersects, commit, fit, start, stop, written };
  };
  return { parts, phrase, usable, fit, range, available, seconds, shift: options.transpose };
}
export type Sketch = NonNullable<ReturnType<Phrase['phrase']>>;
