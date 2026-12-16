import type { GraceNote, NoteEvent, ScorePart } from './types';

// Internal performance metadata only; never serialized or attached to a written note.
export const GRACE_ATTACK = Symbol('grace-attack');
export const ORIGINAL_ATTACK = Symbol('original-model-attack');
export type PerformedNote = NoteEvent & { [GRACE_ATTACK]?: true; [ORIGINAL_ATTACK]?: true };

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
    (g.preserveAttack === undefined || g.preserveAttack === true) &&
    percent(g.stealPrevious) &&
    percent(g.stealFollowing) &&
    (g.makeTimeBeats === undefined ||
      (Number.isFinite(g.makeTimeBeats) && g.makeTimeBeats >= 0 && g.makeTimeBeats <= 8192))
  );
}

/** This branch borrows only from the host attack. Previous-time groups are handled separately. */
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
      ...(g.preserveAttack ? {[ORIGINAL_ATTACK]:true as const} : {}),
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

/** Borrow from one unambiguous sounding attack in the same lane. Never move the host beat. */
export function graceFromPrevious(notes:NoteEvent[], originals:Map<string,NoteEvent>, part:ScorePart) {
  const before=new Map<string,PerformedNote[]>(), trimmed=new Map<string,NoteEvent>();
  for (const host of notes) {
    const original=originals.get(host.id), group=original?.graceBefore;
    if (!original || !group?.length || host.midi===null || original.midi===null || host.velocity<=0 || host.start!==original.start ||
        group.some(g=>g.stealPrevious===undefined || g.stealPrevious<=0 || g.stealFollowing!==undefined || g.makeTimeBeats!==undefined)) continue;
    const fraction=group.reduce((sum,g)=>sum+g.stealPrevious!/100,0);
    if (fraction>=1) continue;
    const lane=(n:NoteEvent)=> (n.staff??1)===(original.staff??1) && (n.voice??'1')===(original.voice??'1');
    const preceding=part.notes.filter(n=>lane(n) && n.start<host.start && Math.abs(n.start+n.duration-host.start)<1e-6);
    if (preceding.length!==1) continue;
    const prior=preceding[0], donor=notes.find(n=>n.id===prior.id);
    if (!donor || donor.midi===null || donor.velocity<=0 || donor.start!==prior.start || Math.abs(donor.duration-prior.duration)>1e-6 ||
        trimmed.has(donor.id) || donor.ornament || donor.articulation || donor.arpeggio || donor.tieTo || donor.graceBefore?.length ||
        part.notes.some(n=>lane(n) && n.id!==donor.id && n.id!==host.id && n.start<host.start+1e-6 && n.start+n.duration>prior.start+1e-6) ||
        notes.some(n=>lane(n) && n.id!==donor.id && n.id!==host.id && n.start<host.start+1e-6 && n.start+n.duration>prior.start+1e-6)) continue;
    const start=host.start-prior.duration*fraction, shift=host.midi-original.midi;
    if (group.some(g=>gracePitch(g,original.midi)+shift<0 || gracePitch(g,original.midi)+shift>127)) continue;
    let cursor=start;
    const heads=group.map((g,i):PerformedNote=>{
      const duration=prior.duration*g.stealPrevious!/100;
      const note:PerformedNote={id:`${host.id}/grace/${i}`,midi:gracePitch(g,original.midi)+shift,start:cursor,duration,
        velocity:host.velocity,origin:host.origin,staff:host.staff,voice:host.voice,[GRACE_ATTACK]:true,
        ...(g.preserveAttack?{[ORIGINAL_ATTACK]:true as const}:{})};
      cursor+=duration;return note;
    });
    trimmed.set(donor.id,{...donor,duration:start-donor.start});before.set(host.id,heads);
  }
  return {before,trimmed};
}
