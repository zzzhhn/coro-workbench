import type { NoteEvent, ScorePart } from './types';
import { vocalPhrases, MIN_BREATH_SECONDS } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

const eps = 1e-6;
const end = (n: NoteEvent) => n.start + n.duration;
function pulse(n: NoteEvent) {
  return (
    n.origin === 'arranged' &&
    hasPitch(n) &&
    !n.sourceRef &&
    !n.tieTo &&
    !n.slurTo &&
    !n.retainedLeadEvent &&
    !n.vocalTask &&
    !n.writtenPitch &&
    !n.graceBefore &&
    !n.arpeggio &&
    !n.fermata &&
    !n.dynamic &&
    !n.ornament &&
    !n.articulation &&
    !n.sourceTuplet &&
    !n.lyricReading &&
    /^(?:dn|dum|dm|du)$/i.test(n.lyric?.trim() ?? '')
  );
}
type Stop = { index: number; release: number; resume: number; cuts: number; cost: number; prev: number };

/**
 * A run of short bass syllables can have no room for a normal sung-vowel
 * breath. Keep every consonant on its existing beat. Find the fewest short
 * releases that let the singer finish the whole run. Prefer a small change
 * to a longer note over clipping a pickup. No partial fix to an impossible run.
 */
export function releaseBassPulses(bass: ScorePart, tempo: number, limitSeconds: number) {
  if (
    bass.role !== 'bass' ||
    bass.symbols?.length ||
    ![tempo, limitSeconds].every((n) => Number.isFinite(n) && n > 0)
  )
    return 0;
  const notes = bass.notes.filter((n) => n.midi !== null && n.velocity > 0).sort((a, b) => a.start - b.start);
  const limit = (tempo * limitSeconds) / 60;
  const rest = (tempo * MIN_BREATH_SECONDS) / 60;
  const minimum = Math.max(0.25, (tempo * 0.13) / 60);
  const changes = new Map<NoteEvent, number>();
  for (const q of vocalPhrases(notes, tempo)) {
    if (q.end - q.start <= limit + eps) continue;
    const run = notes.slice(q.first, q.last + 1);
    if (!run.every((n, i) => pulse(n) && (!i || n.start >= end(run[i - 1]) - eps))) continue;
    const stops: Stop[] = [{ index: -1, release: q.start, resume: q.start, cuts: 0, cost: 0, prev: -1 }];
    for (let i = 0; i < run.length; i++) {
      const n = run[i],
        next = run[i + 1];
      const release = next ? Math.floor((next.start - rest + eps) * 4) / 4 : q.end;
      if (next && (release < n.start + minimum - eps || release >= end(n) - eps)) continue;
      const cut = next ? (end(n) - release) / n.duration : 0;
      const resume = next?.start ?? release;
      const stop: Stop = { index: i, release, resume, cuts: Infinity, cost: Infinity, prev: -1 };
      for (let j = stops.length - 1; j >= 0; j--) {
        const before = stops[j];
        const length = release - before.resume;
        if (length > limit + eps) break;
        const cuts = before.cuts + (next ? 1 : 0);
        const score = before.cost + cut * cut + Math.pow(1 - length / limit, 2);
        if (cuts < stop.cuts || (cuts === stop.cuts && score < stop.cost)) {
          stop.cuts = cuts;
          stop.cost = score;
          stop.prev = j;
        }
      }
      if (stop.prev !== -1) stops.push(stop);
    }
    const finish = stops.at(-1)!;
    if (finish.index !== run.length - 1) continue;
    for (let j = finish.prev; j > 0; j = stops[j].prev) {
      const { index, release } = stops[j];
      changes.set(run[index], release - run[index].start);
    }
  }
  if (changes.size) bass.notes = bass.notes.map((n) => (changes.has(n) ? { ...n, duration: changes.get(n)! } : n));
  return changes.size;
}
