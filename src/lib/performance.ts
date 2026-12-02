import { symbolPerformance, symbolPedalSpans } from './symbolPerformance';
import { notesWithActiveDynamics } from './dynamics';
import { tiedPerformanceNotes } from './noteConnections';
import type { NoteEvent, ScorePart } from './types';

/** Damper pedal: a released key keeps sounding while the pedal is down, until
 * the pedal lifts or the same key is struck again. Written values stay the
 * finger gates; only playback length changes. */
export function pedalSustained(notes: NoteEvent[], pedals: ScorePart['pedals']): NoteEvent[] {
  if (!pedals?.length) return notes;
  const nextSamePitch = new Map<number, number[]>();
  for (const note of notes)
    if (note.midi !== null) (nextSamePitch.get(note.midi) ?? nextSamePitch.set(note.midi, []).get(note.midi)!).push(note.start);
  for (const starts of nextSamePitch.values()) starts.sort((a, b) => a - b);
  const orderedPedals = pedals.every((span, index) => !index || pedals[index - 1].end <= span.start + 1e-6);
  const pedalAt = (release: number) => {
    // New tool intervals (and ordinary source pedal data) are ordered and
    // disjoint. Keep the legacy first-match rule for overlapping source data.
    if (!orderedPedals) return pedals.find(p => p.start < release - 1e-6 && p.end > release + 1e-6);
    let lo = 0, hi = pedals.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pedals[mid].start < release - 1e-6) lo = mid + 1;
      else hi = mid;
    }
    const span = pedals[lo - 1];
    return span?.end > release + 1e-6 ? span : undefined;
  };
  return notes.map((note) => {
    if (note.midi === null || note.velocity <= 0) return note;
    const release = note.start + note.duration;
    // The pedal must be down at the key release and continue past it. A pedal
    // change exactly at the release lifts the dampers then: no extension.
    const pedal = pedalAt(release);
    if (!pedal) return note;
    const starts = nextSamePitch.get(note.midi)!;
    let lo = 0, hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= note.start + 1e-6) lo = mid + 1;
      else hi = mid;
    }
    const restrike = starts[lo];
    const end = Math.min(pedal.end, restrike ?? Infinity);
    return end > release + 1e-6 ? { ...note, duration: end - note.start } : note;
  });
}

export function performanceNotes(part: ScorePart, tempo: number, scoreEnd?: number): NoteEvent[] {
  // Resolve printed dynamics at the written beat before moving any attacks.
  const written = tiedPerformanceNotes(symbolPerformance(part, notesWithActiveDynamics(part)));
  const notes = pedalSustained(written, symbolPedalSpans(part, scoreEnd));
  if (part.role === 'percussion') return notes;

  const rolls = new Map<string, Array<{ note: NoteEvent; index: number }>>();
  notes.forEach((note, index) => {
    if (!note.arpeggio || note.midi === null || note.velocity <= 0) return;
    const key = `${note.start}:${note.arpeggioNumber ?? 1}`;
    const chord = rolls.get(key);
    if (chord) chord.push({ note, index });
    else rolls.set(key, [{ note, index }]);
  });

  for (const chord of rolls.values()) {
    if (chord.length < 2) continue;
    const measured = chord.every(({ note }) =>
      note.arpeggioOffset !== undefined && Number.isFinite(note.arpeggioOffset) && note.arpeggioOffset >= 0,
    );
    if (!measured) {
      const descending = chord.find(({ note }) => note.arpeggioDirection)?.note.arpeggioDirection === 'down';
      chord.sort((a, b) => descending ? b.note.midi! - a.note.midi! : a.note.midi! - b.note.midi!);
    }
    // A printed roll follows its first written value, even when a tie or pedal
    // keeps the keys sounding longer. Wider chords can use up to half that value.
    const printed = chord.every(({ note }) => note.arpeggioAttackDuration !== undefined);
    const shortest = Math.min(...chord.map(({ index }) => {
      const { duration, arpeggioAttackDuration } = written[index];
      return printed ? Math.min(duration, arpeggioAttackDuration!) : duration;
    }));
    const spread = printed ? shortest / 2 : Math.min(.25, .24 * tempo / 60, shortest / 2);
    const spacing = Math.min(.125, shortest / 8, spread / (chord.length - 1));
    const offsets = chord.map(({ note }, index) => measured ? note.arpeggioOffset! : index * spacing);
    // A later edit may shorten a note below its measured delay. Scale the
    // whole roll in that case so the measured attack order still fits.
    const longestRatio = Math.max(...chord.map(({ note }, index) => offsets[index] / note.duration));
    const scale = longestRatio < 1 ? 1 : .5 / longestRatio;
    chord.forEach(({ note, index }, attack) => {
      const delay = offsets[attack] * scale;
      if (delay > 0) notes[index] = { ...note, start: note.start + delay, duration: note.duration - delay };
    });
  }
  return notes;
}
