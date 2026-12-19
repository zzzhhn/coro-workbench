import { metronomeGrid } from './audio';
import { beatsPerBar } from './music';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { planVocalBreaths } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

const EPS = 1e-6;
const CUE = 'groove-s-cue-';
type Span = { start: number; end: number };
type Pitched = NoteEvent & { midi: number };

const pc = (n: number) => (n % 12 + 12) % 12;
const endOf = (n: NoteEvent) => n.start + n.duration;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;
const overlaps = (n: NoteEvent, span: Span) => Math.min(endOf(n), span.end) - Math.max(n.start, span.start) > EPS;
const sung = (n: NoteEvent): n is Pitched => n.midi !== null && n.velocity > 0;
const sounding = (part: ScorePart) => part.notes.filter(sung);
const minorNinth = (a: number, b: number) => [1, 13].includes(Math.abs(a - b));

function voices(project: ScoreProject) {
  const byId = (id: string) => project.parts.find(p => p.id === id);
  const lead = project.parts.find(p => p.role === 'lead');
  const soprano = byId('voice-s'), alto = byId('voice-a'), tenor = byId('voice-t'), bass = byId('voice-b');
  if (!lead || !soprano || !alto || !tenor || !bass) throw new Error('女高合唱配合需要 Solo + SATB 律动编配。');
  return { lead, soprano, alto, tenor, bass };
}

/** Where the choir articulates a change of harmony, and how many of the
 * Alto, Tenor and Bass attack there. The Soprano can share these entries. */
function ensembleContext(project: ScoreProject) {
  const { lead, alto, tenor, bass } = voices(project);
  const chords = project.chords.filter(c => c.pitches.length).sort((a, b) => a.start - b.start);
  const harmony = chords.map((chord, i) => ({ chord, start: chord.start,
    end: Math.min(chord.start + chord.duration, chords[i + 1]?.start ?? Infinity) }));
  const choir = [alto, tenor, bass].map(sounding);
  const inner = [alto, tenor].flatMap(sounding);
  const leadNotes = sounding(lead).filter(hasPitch);
  const weight = (t: number) => choir.filter(notes => notes.some(n => near(n.start, t))).length;
  const onsets = chords.map(c => ({ time: c.start, weight: weight(c.start) })).filter(o => o.weight > 0);
  const isOnset = (t: number) => onsets.some(o => near(o.time, t));
  const chordIndex = (t: number) => chords.reduce((found, c, i) => c.start <= t + EPS ? i : found, -1);
  // A vowel may cover a lead syllable, but not a semitone against it, and
  // it must stay on top of the inner voices with a tone of every chord it spans.
  const fits = (midi: number, gap: Span) => gap.end - gap.start < EPS || (
    harmony.every(h => Math.min(h.end, gap.end) - Math.max(h.start, gap.start) <= EPS ||
      h.chord.pitches.some(p => pc(p) === pc(midi))) &&
    !leadNotes.some(n => overlaps(n, gap) && minorNinth(n.midi, midi)) &&
    !inner.some(n => overlaps(n, gap) && (n.midi > midi || minorNinth(n.midi, midi))));
  return { chords, onsets, weight, isOnset, chordIndex, fits, choir };
}

function vocalSpans(project: ScoreProject, lead: ScorePart, bar: number): Span[] {
  const spans = (project.arrangement?.plan?.sections ?? []).filter(s => s.kind !== 'intro' && s.kind !== 'outro')
    .map(s => ({ start: (s.startBar - 1) * bar, end: (s.startBar - 1 + s.bars) * bar }));
  const notes = sounding(lead);
  if (spans.length || !notes.length) return spans;
  return [{ start: Math.floor(Math.min(...notes.map(n => n.start)) / bar) * bar,
    end: Math.ceil(Math.max(...notes.map(endOf)) / bar) * bar }];
}

/** A short on-beat run that leads without a break into a sustained downbeat
 * the choir shares is a cadential gesture. Its own timing is the point. */
function cadentialPickups(notes: NoteEvent[], isOnset: (t: number) => boolean, weight: (t: number) => number,
                          bar: number, pulse: number) {
  const kept = new Set<string>();
  for (const [i, landing] of notes.entries()) {
    if (!sung(landing) || landing.id.startsWith(CUE) || landing.duration < bar / 2 - EPS ||
      !near(landing.start / bar, Math.round(landing.start / bar)) || !isOnset(landing.start) || weight(landing.start) < 2) continue;
    const chain: NoteEvent[] = [];
    for (let j = i - 1; j >= 0; j--) {
      const n = notes[j];
      const next = chain.at(-1) ?? landing;
      if (!sung(n) || n.id.startsWith(CUE) || n.start < landing.start - bar - EPS || n.duration > pulse + EPS ||
        !near(n.start / pulse, Math.round(n.start / pulse)) || endOf(n) > next.start + EPS ||
        (!chain.length && !near(endOf(n), landing.start))) break;
      chain.push(n);
    }
    if (chain.length) for (const n of [landing, ...chain]) kept.add(n.id);
  }
  return kept;
}

/** Let the Soprano share the choir's harmonic rhythm instead of adding a
 * rhythm of its own. An attack within a beat of a choir entry moves onto it,
 * a release within a beat of the next entry holds to it, and a repeated
 * pitch across a short rest is tied. Notes with no nearby choir entry
 * (answers in the lead's space), instrumental cues and cadential pickups
 * keep their timing. Pitches, the other voices and the chords are unchanged. */
export function ensembleSoprano(project: ScoreProject): ScoreProject {
  const result = structuredClone(project);
  const { lead, soprano } = voices(result);
  const bar = beatsPerBar(result), pulse = metronomeGrid(result).step;
  const spans = vocalSpans(result, lead, bar);
  const { chords, onsets, weight, isOnset, chordIndex, fits } = ensembleContext(result);
  const notes = soprano.notes.map(n => ({ ...n })).sort((a, b) => a.start - b.start);
  const kept = cadentialPickups(notes, isOnset, weight, bar, pulse);
  const spanOf = (n: NoteEvent) => spans.find(s => n.start >= s.start - EPS && n.start < s.end - EPS);
  const free = (n: NoteEvent): n is Pitched => sung(n) && !n.id.startsWith(CUE) && !kept.has(n.id) && !!spanOf(n);

  for (const [i, n] of notes.entries()) {
    if (!free(n)) continue;
    const k = chordIndex(n.start);
    if (k < 0 || near(chords[k].start, n.start)) continue;
    const floor = Math.max(i ? endOf(notes[i - 1]) : -Infinity, spanOf(n)!.start);
    const own = chords[k].start, next = chords[k + 1];
    const options: number[] = [];
    if (n.start - own <= pulse + EPS && isOnset(own) && own >= floor - EPS && fits(n.midi, { start: own, end: n.start }))
      options.push(own);
    if (next && next.start - n.start <= pulse + EPS && isOnset(next.start) && endOf(n) - next.start >= pulse / 2 - EPS &&
      next.pitches.some(p => pc(p) === pc(n.midi))) options.push(next.start);
    // Equal distance: attack with the harmony the pitch was chosen for.
    const start = options.sort((a, b) => Math.abs(a - n.start) - Math.abs(b - n.start) || a - b)[0];
    if (start === undefined) continue;
    n.duration = endOf(n) - start;
    n.start = start;
  }

  for (const [i, n] of notes.entries()) {
    if (!free(n) || chords.some(c => near(c.start, endOf(n)))) continue;
    const end = endOf(n);
    const limit = Math.min(spanOf(n)!.end, notes.slice(i + 1).find(sung)?.start ?? Infinity);
    const target = onsets.find(o => o.time > end + EPS)?.time;
    if (target !== undefined && target - end <= pulse + EPS && target <= limit + EPS && fits(n.midi, { start: end, end: target }))
      n.duration = target - n.start;
  }

  const joined: NoteEvent[] = [];
  for (const n of notes) {
    const previous = joined.at(-1);
    const gap = previous ? n.start - endOf(previous) : -1;
    // A planned breath stays open; elsewhere tie a common tone across a short rest.
    if (previous && free(previous) && free(n) && spanOf(previous) === spanOf(n) && previous.midi === n.midi &&
      !n.lyric && !n.articulation && !n.dynamic && !n.id.includes('-breath-') && gap > -EPS && gap <= bar / 2 + EPS && fits(n.midi, { start: endOf(previous), end: n.start })) {
      previous.duration = endOf(n) - previous.start;
      continue;
    }
    joined.push(n);
  }

  const difficulty = result.arrangement?.options.difficulty;
  const seconds = difficulty === 'easy' ? 8 : difficulty === 'advanced' ? 11 : 9;
  let count = joined.filter(n => n.id.startsWith('groove-s-ensemble-breath-')).length;
  soprano.notes = planVocalBreaths(joined, result.tempo, bar, seconds, () => `groove-s-ensemble-breath-${++count}`, .2).notes;
  return result;
}

export interface SopranoEnsembleMetrics {
  /** Soprano attacks in the window, instrumental cues excluded. */
  attacks: number;
  /** Attacks on a change of harmony where Alto, Tenor or Bass also attacks. */
  onEnsemble: number;
  /** Attacks shared with the Alto or Tenor. */
  withInner: number;
  /** Attacks no other voice (Solo included) shares. */
  orphan: number;
  /** Choir entries the Soprano skips while singing within a beat on both sides. */
  dropouts: number;
  /** Releases neither on a beat nor on a change of harmony. */
  offGridReleases: number;
  soundingBeats: number;
}

export function sopranoEnsembleMetrics(project: ScoreProject, startBeat: number, endBeat: number): SopranoEnsembleMetrics {
  const { lead, soprano } = voices(project);
  const pulse = metronomeGrid(project).step;
  const { chords, onsets, choir } = ensembleContext(project);
  const notes = sounding(soprano).filter(n => !n.id.startsWith(CUE)).sort((a, b) => a.start - b.start);
  const inside = notes.filter(n => n.start >= startBeat - EPS && n.start < endBeat - EPS);
  const attacksOf = (part: NoteEvent[]) => (t: number) => part.some(n => near(n.start, t));
  const [alto, tenor] = choir.map(attacksOf);
  const others = [lead.notes.filter(sung), ...choir].map(attacksOf);
  const range = { start: startBeat, end: endBeat };
  return {
    attacks: inside.length,
    onEnsemble: inside.filter(n => onsets.some(o => near(o.time, n.start))).length,
    withInner: inside.filter(n => alto(n.start) || tenor(n.start)).length,
    orphan: inside.filter(n => !others.some(attacks => attacks(n.start))).length,
    dropouts: onsets.filter(({ time }) => time >= startBeat - EPS && time < endBeat - EPS &&
      !notes.some(n => n.start <= time + EPS && endOf(n) > time + EPS) &&
      notes.some(n => endOf(n) >= time - pulse - EPS && endOf(n) <= time + EPS) &&
      notes.some(n => n.start > time + EPS && n.start <= time + pulse + EPS)).length,
    offGridReleases: inside.filter(n => !near(endOf(n) / pulse, Math.round(endOf(n) / pulse)) &&
      !chords.some(c => near(c.start, endOf(n)))).length,
    soundingBeats: notes.reduce((sum, n) => sum + Math.max(0, Math.min(endOf(n), range.end) - Math.max(n.start, range.start)), 0),
  };
}
