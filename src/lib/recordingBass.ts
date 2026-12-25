import type { ScorePart, ScoreProject } from './types';
import { currentColours, ends, includesTone, pc } from './recordingColours';

/** A bare, regularly re-struck chord is not a written bass riff. Let the
 * singer keep the pulse and answer the root on the second strong beat.
 * Re-read the local anchors when re-opening a draft: edits win. */
export function strummedPulse(source: ScoreProject, bass: ScorePart) {
  const result = new Map<number, number>();
  if (
    source.source.kind !== 'audio' ||
    source.source.analysis?.quality?.accompanimentBassVersion !== 'accompaniment-low-voice-1'
  )
    return result;
  const bars = currentColours(source, bass);
  const possible = new Map<number, number[]>();
  for (const [start, bar] of bars) {
    const chord = bar.chords[0];
    if (
      bar.chords.length !== 1 ||
      chord.start > start ||
      ends(chord) < start + 4 ||
      /\/[A-G]/.test(chord.symbol) ||
      !chord.pitches.length
    )
      continue;
    const root = chord.pitches[0];
    const attacks = bar.bass.filter((n) => n.start >= start);
    if (
      attacks.length < 3 ||
      attacks.length > 4 ||
      !attacks.every(
        (n) =>
          n.midi != null &&
          pc(n.midi - root) === 0 &&
          n.start < start + 3.5 &&
          ends(n) <= start + 4.125 &&
          n.duration >= 0.375 &&
          n.duration <= 1.125 &&
          Math.abs(n.start - Math.round(n.start)) <= 0.125,
      ) ||
      new Set(attacks.map((n) => Math.round(n.start))).size !== attacks.length ||
      attacks.filter((n) => n.id.startsWith('low-')).length < 2
    )
      continue;
    // A real bass instrument, a missing third beat or a diminished fifth
    // keeps the actual pitch. Never invent another attack in an empty slot.
    const fifth = includesTone(chord.pitches, root + 7);
    const change = attacks.find((n) => Math.round(n.start) === start + 2 && n.id.startsWith('low-'));
    possible.set(
      start,
      attacks.map((n) => n.start),
    );
    if (change && fifth) result.set(change.start, 7);
  }
  for (const [start, times] of possible) {
    const repeated = possible.has(start - 4) || possible.has(start + 4);
    for (const at of times) {
      if (!repeated) result.delete(at);
      else if (!result.has(at)) result.set(at, 0);
    }
  }
  return result;
}
