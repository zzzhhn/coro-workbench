import { sameNoteLane, tiedPerformanceNotes } from './noteConnections';
import type { ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';

const EPS = 1e-6;
const KICK_SNARE = new Set([35, 36, 38, 40]);

/**
 * Written cues for comparing two arrangements. A new drum pattern may be
 * intentionally abrupt. These observations neither grade nor rewrite a take.
 * Only 4/4 was examined. Count VP instants, not simultaneous drum components.
 */
export function ensembleEntrances(p: Pick<ScoreProject, 'timeSignature' | 'measures' | 'parts'>) {
  if (p.timeSignature[0] !== 4 || p.timeSignature[1] !== 4 || p.measures < 3) return [];
  const drums = Array.from({ length: p.measures }, () => ({ starts: new Set<number>(), backbeat: false }));
  for (const part of p.parts) {
    if (part.role !== 'percussion') continue;
    for (const n of tiedPerformanceNotes(part.notes)) {
      if (n.midi === null || n.velocity <= 0) continue;
      const bar = drums[Math.floor((n.start + EPS) / 4)];
      if (!bar) continue;
      bar.starts.add(Math.round(n.start / EPS));
      if (KICK_SNARE.has(n.midi)) bar.backbeat = true;
    }
  }
  // A sustained change in density, excluding isolated fills. Local listening
  // selection thresholds, not genre rules or empirical quality cutoffs.
  const pulse = (i: number) => drums[i].backbeat && drums[i].starts.size >= 5;
  const bars = drums.map((_, i) => i).filter(i => i > 0 && i + 1 < drums.length &&
    pulse(i) && pulse(i + 1) && drums[i].starts.size >= 1.8 * drums[i - 1].starts.size);
  if (!bars.length) return [];
  const singers = p.parts.filter(part => ['lead', 'harmony', 'bass'].includes(part.role))
    .map(({ id, notes }) => ({ id, notes: tiedPerformanceNotes(notes).filter(hasPitch)
      .filter(n => n.velocity > 0).sort((a, b) => a.start - b.start) }));

  return bars.flatMap(i => {
    const at = i * 4;
    const attacks: string[] = [], pickups: string[] = [], carried: string[] = [];
    const leaps: { partId: string; semitones: number }[] = [];
    const before = new Set<number>(), after = new Set<number>();
    let wasSinging = false, active = 0;
    for (const { id, notes } of singers) {
      const prior = notes.filter(n => n.start < at - EPS && n.start + n.duration > at - 4 + EPS);
      const next = notes.filter(n => n.start < at + 4 - EPS && n.start + n.duration > at + EPS);
      if (prior.length) wasSinging = true;
      if (next.length) active++;
      if (prior.some(n => n.start + n.duration > at + EPS)) carried.push(id);
      if (prior.some(n => n.start >= at - .75 - EPS)) pickups.push(id);
      for (const n of prior) if (n.start + n.duration > at - .55) before.add(n.midi);
      for (const n of next) if (n.start < at + .45) after.add(n.midi);
      const attacksHere = next.filter(n => Math.abs(n.start - at) <= EPS);
      if (!attacksHere.length) continue;
      attacks.push(id);
      // Avoid making a melodic interval out of two arbitrary chord members.
      const previous = prior.at(-1);
      if (!previous || attacksHere.length !== 1 || !sameNoteLane(previous, attacksHere[0]) ||
          previous.start + previous.duration < at - 1 - EPS || previous.start + previous.duration > at + EPS ||
          prior.some(n => n !== previous && n.start + n.duration > previous.start + EPS)) continue;
      const semitones = attacksHere[0].midi - previous.midi;
      if (Math.abs(semitones) >= 7) leaps.push({ partId: id, semitones });
    }
    if (!wasSinging || active < 2) return [];
    const samePitches = [...before].filter(midi => after.has(midi)).sort((a, b) => a - b);
    const vpAttacks = [i - 1, i, i + 1].map(j => drums[j].starts.size);
    return [{ bar: i + 1, vpAttacks, attacks, carried, pickups, samePitches, leaps }];
  });
}
