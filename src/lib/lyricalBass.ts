import { currentColours, ends, pc, snap, type Colour } from './recordingColours';
import { sungBassSteps } from './keyboardBass';
import type { ChordEvent, ScoreProject } from './types';

export type SingingChord = ChordEvent & {
  movingBass?: number | null;
  bassEntry?: number;
  upperPickup?: number[];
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
  if (turns.length >= 2) return new Map([...bars].map(([t,b])=>[t,{...b,bass:sungBassSteps(b)}]));
}

// After a clear rest, an exposed upper pickup can already imply the next
// harmony. Leave the floor open until the recorded low entrance. Silence
// in the bass estimate alone is not enough to suppress a chord root.
function treblePickup(slot: ChordEvent, bar: Colour, bars: Map<number, Colour>) {
  const a = 2 * (slot.start - bar.start),
    b = 2 * (ends(slot) - bar.start);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 2 || b - a < 3) return;
  if (bar.pitches.slice(a - 2, a).some((row) => row.length)) return;
  const rows = bar.pitches.slice(a, b);
  if (rows[0].length !== 1 || rows.some((row) => !row.length || row.some((m) => m < 72))) return;
  const top = rows.map((row) => Math.max(...row));
  if (new Set(top).size < 3 || top.some((m, i) => i && Math.abs(m - top[i - 1]) > 4)) return;
  const end = ends(slot);
  if (bar.bass.some((n) => n.start < end - 0.25 && ends(n) > slot.start)) return;
  const arrival = b === 8 ? bars.get(end) : bar;
  if (arrival?.bass.some((n) => Math.abs(n.start - end) <= 0.25 && ends(n) >= end + 0.5)) return top;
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
  return edges.map((start, index) => {
    const end = edges[index + 1] ?? stop;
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
    if (!low) {
      // A treble arpeggio after a sustained left hand need not bring
      // in the (often very different) root implied by its upper notes.
      const pedal = bar.bass.find(n=>n.start<=start-1 && ends(n)>=start-.5 && n.duration>=1.5);
      if (pedal?.midi != null && bar.piano && start>bar.start) {
        const keys=bar.piano.keys.slice((start-bar.start)*2,(end-bar.start)*2).flat();
        if (keys.length>0 && keys.every(([m])=>m>pedal.midi!+4))
          return {...slot, movingBass:pc(pedal.midi+shift)};
      }
      const top = treblePickup(slot, bar, bars);
      if (top) {
        slot.bassEntry = end;
        const line = top.map((m) => m + shift - 12);
        const member = (m: number) => slot.pitches.some((p) => pc(p) === pc(m));
        if (member(line.at(-1)!) && new Set(line.filter(member).map(pc)).size >= 2) slot.upperPickup = line;
      }
      return { ...slot, movingBass: null };
    }
    // A quiet bass stem can acquire the fundamental late. Use the
    // simultaneous piano attack only if the same bottom key keeps ringing.
    const i = (start - bar.start) * 2;
    const keys = bar.piano?.keys;
    const struck = keys?.[i]?.some(([m, strength, ms]) => m === low.midi && strength >= 35 &&
      ms != null && !keys[i].some(([k, h]) => k < m && h >= 25) &&
      keys[i + 1]?.some(([k, h]) => k === m && h >= 15));
    const bassEntry = low.start > start + 0.15 && !struck ? low.start : start;
    const repeatedKey = low.id.startsWith('low-piano-') && keys && start>bar.start &&
      bar.bass.some(n=>n!==low && n.midi===low.midi && n.start<start && ends(n)>=start-1.25 &&
        keys.slice(Math.max(0, i-2),i).some(row=>row.some(([m])=>pc(m)===pc(low.midi!))));
    return { ...slot, movingBass: pc(low.midi! + shift), bassEntry, reattack: !repeatedKey && low.start >= start - 0.15 };
  });
}
