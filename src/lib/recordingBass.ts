import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { currentColours, ends, includesTone, pc, near } from './recordingColours';
import { MIN_BREATH_SECONDS } from './vocalBreathing';

type Cell = { start: number; returnAt: number; interval: number; tone?: number; landing?: number };

// A string may become periodic just after a drum attack. Keep the same
// clock for deciding to sing the syllable and for placing it in the score.
export function bassAttack(start: number, hits: ReadonlyMap<number, number>, tempo: number) {
  if (hits.has(start) || !Number.isInteger(start * 16)) return start;
  for (const lag of [0.0625, 0.125]) {
    if ((lag * 60) / tempo > 0.075) break;
    const beat = start - lag;
    if (beat >= 0 && Number.isInteger(beat * 4) && hits.has(beat)) return beat;
  }
  return start;
}

function measuredKicks(p: ScoreProject) {
  if (p.source.analysis?.quality?.drumHitVersion !== 'stem-kit-hits-1') return new Set<number>();
  return new Set(
    p.parts
      .filter((v) => v.role === 'percussion' && v.roleSource !== 'manual' && !v.muted && v.volume > 0)
      .flatMap((v) =>
        v.notes
          .filter((n) => n.origin === 'transcribed' && n.velocity >= 0.5 && (n.midi === 36 || n.midi === 35))
          .map((n) => n.start),
      ),
  );
}

// An actual return after a breath can answer a local kick. It doesn't
// get the fifth or register preference of a repeated guitar pattern.
export function strummedAttacks(
  p: ScoreProject,
  bass: ScorePart,
  strums: ReadonlyMap<number, number>,
  accents: ReadonlyMap<number, number>,
) {
  const attacks = new Set(strums.keys());
  const kicks = measuredKicks(p);
  if (!attacks.size || !kicks.size || bass.muted || !bass.volume) return attacks;
  for (const bar of currentColours(p, bass).values()) {
    for (const [i, n] of bar.bass.entries()) {
      const prev = bar.bass[i - 1];
      if (!prev || n.start < bar.start || n.midi !== prev.midi || n.velocity < 0.5) continue;
      const beat = bassAttack(n.start, accents, p.tempo);
      if (!Number.isInteger(beat) || !kicks.has(beat) || (beat - ends(prev)) * 60 < MIN_BREATH_SECONDS * p.tempo)
        continue;
      if (bar.chords.some((c) => c.start <= beat && ends(c) > beat && includesTone(c.pitches, n.midi!)))
        attacks.add(n.start);
    }
  }
  return attacks;
}

// A plucked pedal can have the same pickup under changing and static chords.
// Keep that pickup. At a change a singer can carry the upper root into the
// next chord; on the static return the VP can have the accent to themselves.
export function pedalGroove(p: ScoreProject, bass: ScorePart): Cell[] {
  if (
    p.source.kind !== 'audio' ||
    bass.muted ||
    !bass.volume ||
    bass.sourceId !== 'bass' ||
    p.source.analysis?.quality?.drumHitVersion !== 'stem-kit-hits-1'
  )
    return [];
  const bars = currentColours(p, bass);
  const kicks = measuredKicks(p);
  const cells: Cell[] = [];
  for (const [t, bar] of bars) {
    const [head, turn] = bar.chords;
    if (head?.start !== t || !head.pitches.length || bar.chords.length > 2) continue;
    const root = head.pitches[0],
      beat = t + 2;
    const strikes = bar.bass.filter((n) => n.start >= t - 0.25 && n.start < t + 3.75);
    // A previous pickup can ring over this barline. Trust the renewed
    // downbeat, not the short release arriving from the preceding bar.
    const first = strikes.find((n) => n.start <= t + 0.25 && n.duration >= 0.75);
    if (!first || pc(first.midi! - root)) continue;
    const pickup = strikes.find((n) => n.start >= beat + 0.75 && n.duration >= 0.375 && pc(n.midi! - root));
    if (
      !pickup ||
      pickup.start > beat + 1.5 ||
      !includesTone(head.pitches, pickup.midi!) ||
      !strikes.some((n) => n.start > pickup.start && !pc(n.midi! - root))
    )
      continue;
    const roll = strikes.filter((n) => n.start > t + 1.25 && n.start < pickup.start);
    if (
      !roll.length ||
      !roll.some((n) => !pc(n.midi! - root) && n.duration <= 0.5) ||
      roll.some((n) => n.duration > 1 || (pc(n.midi! - root) && n.duration >= 0.375))
    )
      continue;
    const cell = { start: t, returnAt: pickup.start, interval: pc(pickup.midi! - root) };
    if (!turn) {
      if (ends(head) >= t + 4 && !head.symbol.includes('/')) cells.push(cell);
      continue;
    }
    const next = bars.get(t + 4),
      after = next?.chords[0];
    if (
      turn.start !== beat ||
      ends(head) !== beat ||
      ends(turn) !== t + 4 ||
      !turn.pitches.length ||
      !includesTone(turn.pitches, root) ||
      !kicks.has(beat) ||
      !next ||
      !after ||
      after.start !== t + 4
    )
      continue;
    const tone = turn.pitches[0];
    if (
      !pc(tone - root) ||
      !includesTone(after.pitches, tone) ||
      !bar.pitches.slice(4).some((row) => includesTone(row, tone)) ||
      !next.pitches.slice(0, 4).some((row) => includesTone(row, tone))
    )
      continue;
    const landing = next.bass.find((n) => Math.abs(n.start - t - 4) <= 0.25 && n.duration >= 0.75);
    if (!landing || landing.start < ends(pickup) - 0.125 || pc(landing.midi! - after.pitches[0])) continue;
    cells.push({ ...cell, tone, landing: landing.start });
  }
  const repeated = cells.filter((c) =>
    cells.some(
      (other) =>
        c !== other &&
        c.interval === other.interval &&
        (c.tone == null) === (other.tone == null) &&
        Math.abs(c.returnAt - c.start - (other.returnAt - other.start)) <= 0.25,
    ),
  );
  return repeated.some((c) => c.tone != null) ? repeated : [];
}

// Operate on the arranged monody only. Register and collision checking follow
// in sungBass, before any upper voice selects a note over this new line.
export function voicePedal(
  line: (NoteEvent & { midi: number })[],
  cells: Cell[],
  shift: number,
  range: readonly [number, number],
) {
  let changes = 0;
  for (const cell of cells) {
    const beat = cell.start + 2;
    const i = line.findIndex((n) => n.start >= beat - 0.25);
    const j = line.findIndex((n) => n.start >= cell.returnAt);
    if (i < 1 || j < i || line[j]?.start !== cell.returnAt) continue;
    const prior = line[i - 1];
    if (prior.start < cell.start - 0.25 || prior.start > beat - 0.375 || ends(prior) > beat + 0.5) continue;
    const reply = [];
    if (cell.tone != null) {
      const arrive = line.find((n) => n.start === cell.landing);
      if (!arrive) continue;
      const midi = near(cell.tone + shift, (range[0] + range[1]) / 2);
      if (midi < range[0] || midi > range[1]) continue;
      arrive.midi = midi;
      reply.push({
        id: 'groove-b-pedal-' + cell.start,
        origin: 'arranged' as const,
        midi,
        start: beat,
        duration: Math.min(1, cell.returnAt - beat),
        velocity: Math.max(0.6, prior.velocity),
        lyric: 'Dum',
      });
    }
    prior.duration = Math.min(beat - prior.start, prior.duration);
    line.splice(i, j - i, ...reply);
    changes++;
  }
  return changes;
}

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
