import type { GraceNote, NoteEvent } from './types';

// Internal performance metadata only; never serialized or attached to a written note.
export const GRACE_ATTACK = Symbol('grace-attack');
export type PerformedNote = NoteEvent & { [GRACE_ATTACK]?: true };

export const GRACE_VALUES = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
  '32nd': 0.125,
  '64th': 0.0625,
  '128th': 0.03125,
} as const;
export const MAX_GRACES = 32;
export const graceValue = (g: GraceNote) => GRACE_VALUES[g.type ?? 'eighth'] * (2 - 2 ** -(g.dots ?? 0));
export function gracePitch(g: GraceNote, host: number | null) {
  return g.midi + (host === null || g.hostMidi === undefined ? 0 : host - g.hostMidi);
}

export function validGrace(g: GraceNote) {
  const midi = (v: number) => Number.isInteger(v) && v >= 0 && v <= 127;
  const percent = (v: number | undefined) => v === undefined || (Number.isFinite(v) && v >= 0 && v <= 100);
  return (
    g &&
    typeof g === 'object' &&
    midi(g.midi) &&
    (g.hostMidi === undefined || midi(g.hostMidi)) &&
    (g.type === undefined || Object.hasOwn(GRACE_VALUES, g.type)) &&
    (g.dots === undefined || (Number.isInteger(g.dots) && g.dots >= 0 && g.dots <= 3)) &&
    (g.slash === undefined || typeof g.slash === 'boolean') &&
    (g.slurToHost === undefined || typeof g.slurToHost === 'boolean') &&
    percent(g.stealPrevious) &&
    percent(g.stealFollowing) &&
    (g.makeTimeBeats === undefined ||
      (Number.isFinite(g.makeTimeBeats) && g.makeTimeBeats >= 0 && g.makeTimeBeats <= 8192))
  );
}

/** The default realization borrows from the host attack, never the whole tied or pedalled tail.
 * Previous-note and inserted-time instructions are preserved as notation, not silently reinterpreted. */
export function graceAttack(host: NoteEvent, original: NoteEvent, tempo: number, octaveShift = 0) {
  const group = original.graceBefore ?? [];
  const attack = Math.min(host.duration, original.start + original.duration - host.start);
  if (
    !group.length ||
    attack <= 0 ||
    host.velocity <= 0 ||
    group.some((g) => g.stealPrevious !== undefined || g.makeTimeBeats !== undefined)
  )
    return { heads: [] as NoteEvent[], host };
  const following = group.reduce((n, g) => n + (g.stealFollowing ?? 0) / 100, 0);
  if (
    following >= 1 ||
    group.some(
      (g) =>
        gracePitch(g, original.midi) + octaveShift < 0 || gracePitch(g, original.midi) + octaveShift > 127,
    )
  )
    return { heads: [] as NoteEvent[], host };
  const unspecified = group.filter((g) => g.stealFollowing === undefined);
  const defaultBudget = unspecified.some((g) => !g.slash)
    ? Math.min(
        attack / 2,
        unspecified.reduce((s, g) => s + graceValue(g), 0),
      )
    : Math.min(attack / 4, ((0.06 * tempo) / 60) * unspecified.length);
  const free = Math.min(defaultBudget, Math.max(0, attack * (1 - following) - 1 / 960));
  const weight = unspecified.reduce((s, g) => s + graceValue(g), 0);
  let cursor = host.start;
  const heads: PerformedNote[] = [];
  for (const [i, g] of group.entries()) {
    const duration =
      g.stealFollowing !== undefined
        ? (attack * g.stealFollowing) / 100
        : weight
          ? (free * graceValue(g)) / weight
          : 0;
    if (duration <= 0) continue;
    heads.push({
      [GRACE_ATTACK]: true,
      id: `${host.id}/grace/${i}`,
      midi: gracePitch(g, original.midi) + octaveShift,
      start: cursor,
      duration,
      velocity: host.velocity,
      staff: host.staff,
      voice: host.voice,
      origin: host.origin,
    });
    cursor += duration;
  }
  return {
    heads,
    host: heads.length ? { ...host, start: cursor, duration: host.start + host.duration - cursor } : host,
  };
}
