import { currentColours, ends, pc, snap, type Colour } from './recordingColours';
import type { ChordEvent, ScoreProject } from './types';

export type SingingChord = ChordEvent & { movingBass?: number | null; reattack?: boolean };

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
    const slot = { ...chord, start, duration: end - start };
    const bar = bars.get(Math.floor(start / 4) * 4);
    if (!bar) return slot;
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
    return { ...slot, movingBass: pc(low.midi! + shift), reattack: Math.abs(low.start - start) <= 0.15 };
  });
}
