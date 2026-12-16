import { backingLines } from './instrumentalWriting';
import { beatsPerBar } from './music';
import { parseChord } from './chordSymbols';
import { MIN_BREATH_SECONDS, vocalPhrases } from './vocalBreathing';
import type { NoteEvent, ScoreProject } from './types';

const EPS = 1e-6;
type Attack = { start: number; pitch: number };
type Figure = { attacks: Attack[]; track: string; key: string };
type Line = { pitches: number[]; score: number; independent: boolean };
const end = (n: NoteEvent) => n.start + n.duration;
const overlaps = (n: NoteEvent, from: number, to: number) =>
  n.midi !== null && n.velocity > 0 && n.start < to - EPS && end(n) > from + EPS;

// Only use a figure where it actually recurs in the accompaniment. A fast
// ornamental pickup may vary, while the last few offbeats identify the riff.
function backingFigures(source: ScoreProject, project: ScoreProject, bar: number, minimum: number) {
  const options = project.arrangement!.options;
  const lead = source.parts.find(p => p.id === options.leadPartId);
  if (!lead) return [];
  const figures: Figure[] = [];
  const counts = new Map<string, number>();
  for (const [i, line] of backingLines(source, lead).entries()) {
    if (line.partId === options.bassPartId || line.clarity < .7) continue;
    const bars = new Map<number, Attack[]>();
    for (const n of line.notes) {
      const start = Math.round(n.start * 4) / 4;
      if (Math.abs(start - n.start) > 1 / 24) continue;
      const index = Math.floor(start / bar);
      const attacks = bars.get(index) ?? [];
      if (!attacks.length || start - attacks.at(-1)!.start >= minimum - EPS)
        attacks.push({ start, pitch: n.midi! + options.transpose });
      bars.set(index, attacks);
    }
    for (const [index, attacks] of bars) {
      if (attacks.length < 3) continue;
      const cells = [attacks.slice(-3)];
      if (attacks.length > 3) cells.push(attacks.slice(0, 3), attacks.slice(-4));
      for (const notes of cells) {
        if (notes.some((n, j) => j && n.start - notes[j-1].start > 1.5)) continue;
        const key = i + '/' + notes.map(n => n.start - index * bar).join(',');
        counts.set(key, (counts.get(key) ?? 0) + 1);
        figures.push({ attacks: notes, key, track: line.source });
      }
    }
  }
  return figures.filter(f => counts.get(f.key)! > 1);
}

/** S2 can articulate a pulse under an S1 sustain or answer in the space it
 * leaves. Prefer a stepwise contour from the band, allowing a brief meeting
 * with an adjacent singer but never an entire phrase in unison. */
export function sopranoRelays(source: ScoreProject, project: ScoreProject, occupied: NoteEvent[]) {
  const bar = beatsPerBar(project);
  const minimum = Math.max(.5, Math.ceil(project.tempo * .23 / 60 * 4) / 4);
  const breath = Math.max(.5, project.tempo * MIN_BREATH_SECONDS / 60);
  const part = (id: string) => project.parts.find(p => p.id === id)?.notes ?? [];
  const upper = part('voice-s'), lower = part('voice-a'), solo = part('solo');
  const others = [...part('voice-t'), ...part('voice-b')];
  const limit = Math.min(project.arrangement!.options.grooveEndBar ?? project.measures, project.measures) * bar;
  const existing = vocalPhrases(occupied, project.tempo);
  const choices = [];
  for (const { attacks, track } of backingFigures(source, project, bar, minimum)) {
    const from = attacks[0].start, last = attacks.at(-1)!.start;
    const barEnd = (Math.floor(from / bar) + 1) * bar;
    const to = Math.min(barEnd, last + 1);
    if (to > limit || to - last < minimum - EPS || (to - from) * 60 / project.tempo > 6) continue;
    if (!solo.some(n => overlaps(n, barEnd - bar, barEnd))) continue;
    if (occupied.some(n => overlaps(n, from - breath, to))) continue;
    // A pickup can land directly on a written harmony. Treat the two as
    // one breath, and require a singable approach into its actual first note.
    const follow = existing.find(p => p.start >= to - EPS && p.start < to + breath - EPS);
    if (follow && (follow.end - from) * 60 / project.tempo > 6) continue;
    const landing = follow ? occupied[follow.first].midi : null;
    const independentAttacks = attacks.filter(a => !upper.some(n => n.midi !== null && Math.abs(n.start - a.start) < EPS));
    if (independentAttacks.length < 2) continue;

    let paths: Line[] = [{ pitches: [], score: 0, independent: false }];
    for (const [j, a] of attacks.entries()) {
      const until = attacks[j+1]?.start ?? to;
      const harmony = project.chords.filter(c => c.start < until - EPS && c.start + c.duration > a.start + EPS);
      let covered = a.start;
      const tones = harmony.map(c => {
        if (c.start > covered + EPS || parseChord(c.symbol)?.noChord) return [];
        covered = Math.max(covered, c.start + c.duration);
        return (c.pitches.length ? c.pitches : parseChord(c.symbol)?.pitches ?? []).map(m => m % 12);
      });
      if (covered < until - EPS) { paths = []; break; }
      const sounding = (notes: NoteEvent[]) => notes.filter(n => overlaps(n, a.start, until)).map(n => n.midi!);
      const high = sounding(upper), low = sounding(lower), lead = sounding(solo);
      const choir = [...high, ...low, ...sounding(others), ...lead];
      const next = new Map<string, Line>();
      for (let m = Math.max(62, ...low); m <= Math.min(74, ...high); m++) {
        if (!tones.every(chord => chord.includes(m % 12)) || lead.includes(m) ||
            choir.some(p => [1, 11].includes(Math.abs(p - m) % 12))) continue;
        const shared = high.includes(m) || low.includes(m);
        for (const path of paths) {
          const motion = j ? m - path.pitches[j - 1] : 0;
          if (Math.abs(motion) > 5) continue;
          if (j === attacks.length - 1 && landing !== null && Math.abs(landing - m) > 5) continue;
          if (j >= 2 && !motion && path.pitches[j-2] === m) continue;
          const direction = j ? Math.sign(a.pitch - attacks[j - 1].pitch) : 0;
          const score = path.score + (shared ? -1 : 1) - .14 * Math.abs(m - 67)
            + (a.pitch % 12 === m % 12 ? .8 : 0)
            + (j && direction === Math.sign(motion) ? 1.6 : 0)
            - .25 * Math.abs(motion) - (j && !motion ? .6 : 0);
          const independent = path.independent || !shared;
          const state = m + '/' + independent;
          if (score > (next.get(state)?.score ?? -Infinity))
            next.set(state, { pitches: [...path.pitches, m], score, independent });
        }
      }
      paths = [...next.values()];
      if (!paths.length) break;
    }
    const best = paths.filter(p => p.independent && new Set(p.pitches).size > 1)
      .sort((a,b) => b.score - a.score)[0];
    if (!best) continue;
    const notes: NoteEvent[] = attacks.map(({ start }, i) => ({
      id: 'voice-s2-relay-' + start, start, midi: best.pitches[i],
      duration: (attacks[i+1]?.start ?? to) - start, velocity: i === 0 ? .56 : .5,
      lyric: i === 0 ? 'doo' : i === attacks.length - 1 ? 'dum' : 'da', origin: 'arranged',
    }));
    choices.push({ from, to, notes, track, score: best.score + independentAttacks.length });
  }
  const selected: typeof choices = [];
  // Let the rest of the ensemble answer before the next entrance.
  for (const candidate of choices.sort((a,b) => b.score - a.score || a.from - b.from)) {
    if (selected.some(p => p.to + Math.max(breath, bar / 2) > candidate.from + EPS &&
        candidate.to + Math.max(breath, bar / 2) > p.from + EPS)) continue;
    selected.push(candidate);
  }
  return selected.sort((a,b) => a.from - b.from);
}
