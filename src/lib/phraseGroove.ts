import { hasPitch } from './vocalDelivery';
import { vocalPhrases } from './vocalBreathing';
import type { NoteEvent, ScoreProject } from './types';

type Pulse = { beat: number; pitches: number[] };
export type GroupPlan = {
  hits: number[];
  task: 'hold' | 'answer' | 'pulse';
  anchor: 'A' | 'T';
  lowHits?: number[];
  /** A low stroke on the strumming instrument, distinct from the bass track. */
  lastPluck?: number;
};
const bar = (t: number) => Math.floor(t / 4);
const distinct = (notes: number[]) => new Set(notes.map((n) => n % 12)).size;

// Keep attacks separate by instrument. Two unrelated single notes are not a strum.
export function readPhraseGroove(source: ScoreProject, leadId: string, layered = false) {
  if (source.timeSignature[0] !== 4 || source.timeSignature[1] !== 4) return;
  const chords = new Map<number, number[]>(),
    drums = new Set<number>();
  const bassLengths = new Map<number, number>();
  const strummer = new Map<number, string>();
  const plucks = new Map<string, Set<number>>();
  const low: Pulse[] = [],
    implied: Pulse[] = [];
  const downbeats = new Set(
    source.parts
      .filter((p) => p.id !== leadId && p.role === 'bass')
      .flatMap((p) =>
        p.notes
          .filter(
            (n) =>
              n.midi !== null && (!layered || hasPitch(n)) && n.velocity > 0 && Number.isInteger(n.start),
          )
          .map((n) => n.start),
      ),
  );
  const phrases = vocalPhrases(source.parts.find((p) => p.id === leadId)?.notes ?? [], source.tempo);
  const breaks = phrases
    .filter((p, i) => i > 0 && p.start - phrases[i - 1].end >= 1)
    .map((p) => Math.floor(p.start / 4) * 4);
  for (const part of source.parts) {
    if (part.id === leadId || !['instrument', 'bass', 'percussion'].includes(part.role)) continue;
    const tied = new Set(part.notes.map((n) => n.tieTo).filter(Boolean));
    const attacks = new Map<number, number[]>();
    const lengths = new Map<number, number>();
    for (const n of part.notes) {
      if (n.midi === null || (layered && !hasPitch(n)) || n.velocity <= 0 || tied.has(n.id)) continue;
      const t = n.start;
      if (part.role === 'percussion') {
        if ([35, 36, 38, 40].includes(n.midi)) drums.add(t);
        continue;
      }
      const group = attacks.get(t) ?? [];
      group.push(n.midi);
      attacks.set(t, group);
      if (part.role === 'bass') lengths.set(t, Math.max(n.duration, lengths.get(t) ?? 0));
    }
    // A whole strummed track may consistently trail the beat. Only learn a
    // phase from chord attacks, and require independent downbeat support below.
    const stacks = [...attacks].filter(([, p]) => distinct(p) >= 2);
    const phases = stacks.map(([t]) => t - Math.round(t)).sort((a, b) => a - b);
    const offset = phases[Math.floor(phases.length / 2)] ?? 0;
    const late = stacks.filter(([t]) => Math.abs(t - Math.round(t) - offset) < 0.015);
    const delayed =
      Math.abs(offset) <= 0.15 &&
      Math.abs(offset) > 0.055 &&
      late.length >= 8 &&
      late.length >= stacks.length * 0.85 &&
      late.filter(([t]) => downbeats.has(Math.round(t))).length >= late.length / 4;
    for (const [raw, pitches] of attacks) {
      const adjusted = delayed && distinct(pitches) >= 2 ? raw - offset : raw;
      const beat = Math.round(adjusted * 4) / 4;
      if (Math.abs(adjusted - beat) > 0.055) continue;
      const bottom = Math.min(...pitches);
      if (part.role === 'bass') {
        low.push({ beat, pitches: [bottom] });
        bassLengths.set(beat, Math.max(bassLengths.get(beat) ?? 0, lengths.get(raw) ?? 0));
      } else if (distinct(pitches) >= 2) {
        if (distinct(chords.get(beat) ?? []) < distinct(pitches)) {
          chords.set(beat, pitches);
          strummer.set(beat, part.id);
        }
      } else if (bottom <= 55) {
        implied.push({ beat, pitches: [bottom] });
        const times = plucks.get(part.id) ?? new Set<number>();
        times.add(beat);
        plucks.set(part.id, times);
      }
    }
  }
  // A separate bass can wait until the refrain. Keep the guitar's low
  // string in other bars, without doubling a written bass attack.
  const bassBars = new Set(low.map((p) => bar(p.beat)));
  const bass = (
    layered ? [...low, ...implied.filter((p) => !bassBars.has(bar(p.beat)))] : low.length ? low : implied
  ).sort((a, b) => a.beat - b.beat);
  const beats = [...chords.keys()].sort((a, b) => a - b);
  if (new Set(beats.map(bar)).size < 2) return;
  const support = new Set([...drums, ...bass.map((p) => p.beat)]);
  return {
    bass,
    chords,
    bassBars,
    tempo: source.tempo,
    bassLengths,
    plan(start: number, end: number, lead: NoteEvent[], easy: boolean, lo: number, hi: number, pedal = false): GroupPlan {
      const active = lead.filter((n) => n.start < end && n.start + n.duration > start);
      const space = (t: number) => !active.some((n) => n.start <= t && n.start + n.duration > t);
      const sectionStart = lo,
        sectionEnd = hi;
      for (const boundary of breaks) {
        if (boundary <= start) lo = Math.max(lo, boundary);
        else {
          hi = Math.min(hi, boundary);
          break;
        }
      }
      const crowd = active.filter((n) => n.start >= start).length >= ((end - start) * 120) / source.tempo;
      const spacing = easy ? 1 : 0.75;
      const phrase = beats.filter((t) => t >= lo && t < hi && Math.abs(bar(t) - bar(start)) <= 2);
      const ranked = phrase
        .filter((t) => t >= start && end - t >= 0.5)
        .map((t) => {
          const repeats = phrase.filter((u) => u !== t && (u - t) % 4 === 0).length;
          const answer = space(t) && active.some((n) => n.start < t);
          const clash = active.some((n) => Math.abs(n.start - t) < 0.12);
          return {
            t,
            answer,
            proof: repeats > 0 || support.has(t),
            score: Math.min(2, repeats) + Number(support.has(t)) + Number(answer) * 2 - Number(clash) * 1.5,
          };
        })
        .sort((a, b) => b.score - a.score || a.t - b.t);
      // Look for the same offbeat chord figure above a separate bass pulse.
      // Require recurrence as a group, not a union of individually common beats.
      if (!easy && end - start >= 3 && source.tempo <= 120) {
        const off = phrase.filter((t) => t >= start && t <= end - 0.5 && !Number.isInteger(t));
        const lowHits = [
          ...new Set(
            bass
              .filter((p) => p.beat >= start && p.beat <= end - 0.5 && Number.isInteger(p.beat))
              .map((p) => p.beat),
          ),
        ];
        const sameStack = off.every((t) => {
          const shape = (x: number) => [...new Set(chords.get(x)!.map((n) => n % 12))].sort().join(',');
          return shape(t) === shape(off[0]);
        });
        const repeats = [-8, -4, 4, 8].some((delta) =>
          off.every((t) => t + delta >= sectionStart && t + delta < sectionEnd && chords.has(t + delta)),
        );
        // The rhythm can continue over a held bass at a section boundary.
        // Require the same player on both sides, including the next bar.
        const player = strummer.get(off[0]);
        const through = layered && pedal && end - start === 4 && lowHits.length === 1 &&
          bassBars.has(bar(start)) && player !== undefined &&
          off.every((t) => [-4, 0, 4].every((d) => strummer.get(t + d) === player));
        if (
          off.length >= 3 &&
          off[0] - start <= 1 &&
          (lowHits.length >= 2 || through) &&
          sameStack &&
          repeats &&
          off.every((t, i) => !i || t - off[i - 1] >= 0.5)
        ) {
          // Leave room for one vowel in a run of closely spaced guitar strokes.
          const hits: number[] = [];
          for (const [i, t] of off.entries()) {
            if (t - hits[hits.length - 1] === 0.5 && off[i + 1] - t === 0.5) continue;
            hits.push(t);
          }
          const plan: GroupPlan = { hits, task: 'pulse', anchor: 'T', lowHits };
          if (through) {
            const pickup = Math.floor(hits.at(-1)!);
            if (pickup > lowHits[0] && pickup > hits.at(-2)! && hits.at(-1)! - pickup >= 0.5 &&
              plucks.get(player)?.has(pickup)) plan.lastPluck = pickup;
          }
          return plan;
        }
      }
      const straight = phrase.every(Number.isInteger);
      const first = ranked.find((p) => p.t - start <= 0.75 && p.proof)?.t ?? start;
      const hits = [first];
      let task: GroupPlan['task'] = 'hold';
      for (const p of ranked) {
        if (!p.proof || p.score <= 0 || p.t <= first || hits.some((t) => Math.abs(t - p.t) < spacing))
          continue;
        if ((crowd || straight) && !p.answer && !(straight && support.has(p.t) && !crowd)) continue;
        hits.push(p.t);
        if (p.answer) task = 'answer';
        else if (task === 'hold') task = 'pulse';
        if (hits.length >= (easy || crowd || end - start < 3 ? 2 : 3)) break;
      }
      return { hits: hits.sort((a, b) => a - b), task, anchor: task === 'answer' ? 'A' : 'T' };
    },
  };
}
