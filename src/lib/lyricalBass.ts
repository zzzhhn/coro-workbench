import { currentColours, ends, pc, snap, type Colour } from './recordingColours';
import type { ChordEvent, ScoreProject } from './types';

export type SingingChord = ChordEvent & {
  movingBass?: number | null;
  bassEntry?: number;
  reattack?: boolean;
  ringing?: number[];
};

// Only ask a singer to carry colours already in the harmony. Repeated
// octaves in one frame are a single observation; a passing key is not a pad.
function ringingKeys(chord: ChordEvent, bar: Colour, shift: number) {
  const rows = bar.pitches.slice(
    Math.ceil(2 * (chord.start - bar.start)),
    Math.floor(2 * (ends(chord) - bar.start)),
  );
  if (rows.length < 2) return;
  const heard = new Set(chord.pitches.map(pc));
  return [...heard].filter(
    (m) =>
      rows.filter((row) => row.some((n) => pc(n + shift) === m)).length >= Math.max(2, rows.length * 0.5),
  );
}

/** Slow moving bass can lead a change under the same vowel. Only use it
 * on the original recording grid while the local estimate is still intact. */
export function movingLine(p: ScoreProject) {
  const q = p.source.analysis?.quality;
  const part = p.parts.find((v) => v.role === 'bass');
  if (
    p.source.kind !== 'audio' ||
    q?.bassLineVersion !== 'periodic-bass-1' ||
    !part ||
    part.muted ||
    !part.volume ||
    p.tempo > 120
  )
    return;
  const bars = currentColours(p, part);
  const turns = [...bars.values()].filter(
    (b) =>
      new Set(
        b.bass
          .filter((n) => n.duration >= 0.5 && ends(n) >= b.start + 0.5 && n.start < b.start + 3.75)
          .map((n) => pc(n.midi!)),
      ).size >= 2,
  );
  if (turns.length >= 2) return bars;
}

/** Split only the voicing windows, not the written harmony. A hanging
 * release must not become the bass for the whole of the following bar. */
export function followLine(chord: ChordEvent, bars: Map<number, Colour>, shift: number): SingingChord[] {
  const cut = new Set([chord.start]);
  const stop = ends(chord);
  for (let t = Math.floor(chord.start / 4) * 4; t < stop; t += 4) {
    const bar = bars.get(t);
    if (!bar) continue;
    if (t > chord.start) cut.add(t);
    if (t + 4 < stop) cut.add(t + 4);
    for (const n of bar.bass) {
      const onset = snap(n);
      // Rounding a late entry up to the next eighth can make what was a
      // rest or a slide look like a separate singable chord-root attack.
      const edge = Math.max(t, chord.start);
      if (n.start > edge && n.start < edge + 0.5) continue;
      if (
        n.duration < 0.5 ||
        Math.abs(onset - n.start) > 0.15 ||
        onset < t ||
        onset >= t + 4 ||
        onset < chord.start + 0.5 ||
        onset > stop - 0.5
      )
        continue;
      cut.add(onset);
    }
  }
  const edges = [...cut].sort((a, b) => a - b);
  return edges.map((start, i) => {
    const end = edges[i + 1] ?? stop;
    const slot: SingingChord = { ...chord, start, duration: end - start };
    const bar = bars.get(Math.floor(start / 4) * 4);
    if (!bar) return slot;
    slot.ringing = ringingKeys(slot, bar, shift);
    const low = bar.bass
      .filter(
        (n) =>
          n.duration >= 0.5 &&
          n.start <= start + 0.375 &&
          Math.min(end, ends(n)) - Math.max(n.start, start) >= 0.375,
      )
      .sort((a, b) => b.start - a.start)[0];
    // null denotes an observed rest. Keep the chord's own inversion then.
    if (!low) return { ...slot, movingBass: null };
    const bassEntry = low.start > start + 0.15 ? low.start : start;
    return { ...slot, movingBass: pc(low.midi! + shift), bassEntry, reattack: low.start >= start - 0.15 };
  });
}
