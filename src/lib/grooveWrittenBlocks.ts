import { metronomeGrid } from './audio';
import { exactBlockChord } from './harmonyEvidence';
import type { ChordEvent, NoteEvent, ScorePart, ScoreProject } from './types';

type Played = NoteEvent & { midi: number };
const played = (n: NoteEvent): n is Played => n.midi !== null && n.velocity > 0;
const kit = (p: ScorePart) => p.role === 'percussion' || p.clef === 'percussion' ||
  /^(?:drum\s*(?:set|kit|s)?|d\.\s*set|kit|架子鼓|鼓组)$/i.test(p.name.trim());

/** Replace a whole-bar hypothesis only when a keyboard and an independent
 * bass both articulate a different identifiable chord within that bar. */
export function refineGrooveBlocks(source: ScoreProject, fallback: ChordEvent[], leadId: string, bass?: ScorePart) {
  if (!bass || kit(bass) || bass.id === leadId || source.chords.length) return fallback;
  const { step, measure } = metronomeGrid(source);
  const minLength = step / 2, tick = (start: number) => Math.round(start * 960);
  const bassAt = new Map<number, number>();
  for (const n of bass.notes.filter(played)) if (n.duration >= minLength)
    bassAt.set(tick(n.start), Math.min(bassAt.get(tick(n.start)) ?? Infinity, n.midi));
  const tracks = source.parts.filter(p => p.id !== bass.id && p.id !== leadId && !kit(p) && p.program <= 7);
  const proposals = new Map<number, ChordEvent[][]>();
  for (const track of tracks) {
    const groups = new Map<number, Played[]>();
    for (const n of track.notes.filter(played)) if (n.duration >= minLength) {
      const t = tick(n.start), group = groups.get(t) ?? [];
      group.push(n); groups.set(t, group);
    }
    const bars = new Map<number, Array<{ start: number; chord?: ReturnType<typeof exactBlockChord> }>>();
    let ringing: Played[] = [];
    for (const [t, notes] of [...groups].sort(([a], [b]) => a - b)) {
      const start = t / 960;
      ringing = ringing.filter(n => n.start + n.duration >= start + minLength - 1 / 960);
      ringing.push(...notes);
      if (new Set(notes.map(n => n.midi % 12)).size < 2) continue;
      const low = bassAt.get(t), bar = Math.floor(start / measure);
      const entries = bars.get(bar) ?? [];
      entries.push({ start, chord: low === undefined ? undefined : exactBlockChord(ringing.map(n => n.midi), low) });
      bars.set(bar, entries);
    }
    for (const [bar, entries] of bars) {
      entries.sort((a, b) => a.start - b.start);
      if (entries[0].start !== bar * measure || entries.some(e => !e.chord) ||
          new Set(entries.map(e => e.chord?.symbol)).size < 2) continue;
      const changes = entries.filter((e, i) => !i || e.chord!.symbol !== entries[i - 1].chord!.symbol);
      const proposed = changes.map(({ start, chord }, i) => ({ ...chord!, start,
        duration: (changes[i + 1]?.start ?? (bar + 1) * measure) - start }));
      if (proposed.some(c => c.duration < minLength)) continue;
      const options = proposals.get(bar) ?? []; options.push(proposed); proposals.set(bar, options);
    }
  }
  return fallback.flatMap(c => {
    const options = proposals.get(c.start / measure);
    if (c.duration !== measure || !options?.length || !options.every(o => JSON.stringify(o) === JSON.stringify(options[0]))) return [c];
    return options[0];
  });
}
