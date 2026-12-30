import { symbolPerformance, symbolPedalSpans } from './symbolPerformance';
import { noteGateRatio, notesWithActiveDynamics } from './dynamics';
import { tiedPerformanceNotes } from './noteConnections';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { writtenVoice } from './sungGrid';
import { lookupSymbol, signatureAt } from './symbolTools';
import { ornamentNeighbour } from './music';
import { GRACE_ATTACK, graceAttack, graceFromPrevious, type PerformedNote } from './graceNotes';
import { symbolOctaveOffset } from './musicXmlSymbols';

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

function realizeOrnament(note: NoteEvent, original: NoteEvent, part: ScorePart, tempo: number, key: string): NoteEvent[] {
  if (!note.ornament || note.midi === null || original.midi === null || note.velocity <= 0) return [note];
  const principal = note.midi;
  const staff = original.staff ?? part.staves?.[0]?.number ?? 1;
  const keyMark = signatureAt(part, staff, original.start, 'key-signatures');
  const writtenKey = (keyMark && lookupSymbol(keyMark.tool)?.notation) ?? key;
  const neighbour = (direction: 1 | -1) => {
    const written = ornamentNeighbour(original, writtenKey, direction);
    const pitch = written === undefined ? undefined : written + principal - original.midi!;
    return pitch !== undefined && pitch >= 0 && pitch <= 127 ? pitch : undefined;
  };
  const upper = neighbour(1);
  const lower = neighbour(-1);
  const attack = Math.min(note.duration, original.start + original.duration - note.start);
  if (attack < 1 / 60) return [note];

  let pitches: Array<number | undefined>;
  switch (note.ornament) {
    case 'trill': {
      const pairs = Math.min(32, Math.max(2, Math.round(attack * 60 / tempo * 6)));
      pitches = Array.from({ length: pairs * 2 }, (_, index) => index % 2 === 0 ? upper : principal);
      break;
    }
    case 'upper-mordent': pitches = [principal, upper, principal]; break;
    case 'lower-mordent': pitches = [principal, lower, principal]; break;
    case 'turn': pitches = [upper, principal, lower, principal]; break;
    case 'inverted-turn': pitches = [lower, principal, upper, principal]; break;
  }
  if (pitches.some(pitch => pitch === undefined)) return [note];
  const pulse = note.ornament === 'trill' ? attack / pitches.length : Math.min(attack / pitches.length, .065 * tempo / 60);
  return pitches.map((midi, index) => ({
    ...note,
    midi: midi!,
    start: note.start + index * pulse,
    // The final principal note sustains any remaining tie or pedal tail.
    duration: index === pitches.length - 1 ? note.duration - index * pulse : pulse,
  }));
}

/** Score-clock events before the sampler joins two pitches into one sung vowel. */
export function scoreEvents(project: ScoreProject, part: ScorePart): NoteEvent[] {
  const [beats, unit] = project.timeSignature;
  return performanceNotes(writtenVoice(project, part), project.tempo, project.measures * beats * 4 / unit, project.key);
}

export function performanceNotes(part: ScorePart, tempo: number, scoreEnd?: number, key = 'C'): NoteEvent[] {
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
  if (!notes.some(note => note.ornament || note.graceBefore?.length)) return notes;
  const originals = new Map(part.notes.map(note => [note.id, note]));
  const previous=graceFromPrevious(notes,originals,part);
  return notes.flatMap(scheduled => {
    const note=previous.trimmed.get(scheduled.id)??scheduled;
    const original = originals.get(note.id)!;
    const shift = note.midi !== null && original.midi !== null ? note.midi-original.midi : symbolOctaveOffset(part,original);
    const {heads,host} = graceAttack(note,original,tempo,shift);
    return [...(previous.before.get(note.id)??[]),...heads,...(host.ornament ? realizeOrnament(host,original,part,tempo,key) : [host])];
  });
}

/** A GM channel cannot keep two overlapping voices of the same pitch
 * independent. Keep the unornamented chord tone sounding through the overlap. */
export function midiPerformanceNotes(part: ScorePart, tempo: number, scoreEnd: number, key: string): NoteEvent[] {
  const notes: PerformedNote[] = performanceNotes(part, tempo, scoreEnd, key);
  if (part.role === 'percussion' || !notes.some(note => note.ornament || note[GRACE_ATTACK])) return notes;
  const held = new Map<number, Array<{ start: number; end: number }>>();
  for (const note of notes) {
    if (note.midi === null || note.ornament || note[GRACE_ATTACK] || note.velocity <= 0) continue;
    const span = { start: note.start, end: note.start + note.duration * noteGateRatio(note) };
    const spans = held.get(note.midi);
    if (spans) spans.push(span);
    else held.set(note.midi, [span]);
  }
  // Merge spans solely for the collision lookup. The exported notes retain
  // their original attacks, gates, velocities and independent voice timing.
  for (const [midi, spans] of held) {
    const merged: typeof spans = [];
    for (const span of spans.sort((a, b) => a.start - b.start)) {
      const previous = merged.at(-1);
      if (previous && span.start < previous.end) previous.end = Math.max(previous.end, span.end);
      else merged.push(span);
    }
    held.set(midi, merged);
  }
  return notes.filter(note => {
    if ((!note.ornament && !note[GRACE_ATTACK]) || note.midi === null) return true;
    const spans = held.get(note.midi);
    if (!spans) return true;
    let first = 0, last = spans.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (spans[middle].end <= note.start + 1e-6) first = middle + 1;
      else last = middle;
    }
    return first === spans.length || spans[first].start >= note.start + note.duration * noteGateRatio(note) - 1e-6;
  });
}
