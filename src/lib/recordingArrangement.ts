import { hasPitch } from './vocalDelivery';
import { readPhraseGroove } from './phraseGroove';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

const bars = (notes: NoteEvent[]) => new Set(notes.map((n) => Math.floor(n.start / 4)));
const end = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;
const valid = (n: NoteEvent) => n.velocity > 0 && hasPitch(n);
const enough = (value: unknown, minimum: number) =>
  typeof value === 'number' && value >= minimum && value <= 1;

// Receipts describe the analysis at import. Recheck what is actually in the
// score, since a singer may remove a stem or replace part of the harmony.
export function recordingBasis(p: ScoreProject, lead: ScorePart) {
  if (p.source.kind !== 'audio' || p.timeSignature.join('/') !== '4/4') return;
  const q = p.source.analysis?.quality;
  if (q?.accompanimentHarmonyVersion !== 'accompaniment-segments-1' || !enough(q.harmonyCoverage, 0.5))
    return;
  const changes = p.chords.filter((c) => new Set(c.pitches.map((m) => m % 12)).size >= 2);
  const sung = lead.notes.filter(valid);
  if (
    changes.length < 2 ||
    !sung.length ||
    sung.filter((n) => changes.some((c) => n.start >= c.start && n.start < end(c))).length < sung.length / 2
  )
    return;
  const supported = Math.max(2, Math.ceil(bars(sung).size / 3));
  const candidates = p.parts.filter(
    (v) => v.id !== lead.id && v.role === 'bass' && bars(v.notes.filter(valid)).size >= supported,
  );
  const bass =
    q.bassLineVersion === 'periodic-bass-1' && enough(q.bassPeriodicShare, 0.6)
      ? (candidates.find((v) => v.sourceId === 'bass') ??
        (candidates.length === 1 ? candidates[0] : undefined))
      : undefined;
  const kit =
    q.drumHitVersion === 'stem-kit-hits-1'
      ? p.parts
          .filter((v) => v.role === 'percussion' && v.id !== lead.id)
          .flatMap((v) =>
            v.notes.filter(
              (n) => n.velocity >= 0.5 && hasPitch(n) && [35, 36, 37, 38, 39, 40].includes(n.midi),
            ),
          )
      : [];
  const accents = new Map<number, number>();
  for (const n of kit) accents.set(n.start, Math.max(n.velocity, accents.get(n.start) ?? 0));
  const driven = !!bass && bars(kit).size >= supported && accents.size >= 2 * supported;
  const accompaniment = readPhraseGroove(p, lead.id, true);
  const offbeats = [...(accompaniment?.chords.keys() ?? [])].filter((t) => !Number.isInteger(t));
  const strums = new Set(
    offbeats
      .filter((t) => [-8, -4, 4, 8].some((d) => accompaniment!.chords.has(t + d)))
      .map((t) => Math.floor(t / 4)),
  ).size;
  // Let a recurring syncopated accompaniment carry quieter songs with
  // little kit. A couple of incidental short chords are not a groove.
  const comping = !!accompaniment && strums >= supported;
  return { bass, accents, driven, accompaniment, comping };
}

export type RecordingBasis = NonNullable<ReturnType<typeof recordingBasis>>;
