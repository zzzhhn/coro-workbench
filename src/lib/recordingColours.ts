import type { ChordEvent, NoteEvent, ScorePart, ScoreProject, SourceInfo } from './types';
import { vocalAnchorsMatch } from './independentVocals';

export type Colour = NonNullable<NonNullable<SourceInfo['analysis']>['ensembleColours']>['bars'][number];
export const pc = (n: number) => ((n % 12) + 12) % 12;
export const ends = (n: { start: number; duration: number }) => n.start + n.duration;
export const includesTone = (pitches: number[], m: number) => pitches.some((x) => pc(x - m) === 0);
export const near = (pitch: number, centre: number) => pitch + 12 * Math.round((centre - pitch) / 12);
export const byStart = (a: NoteEvent, b: NoteEvent) => a.start - b.start;

const sameChord = (c: ChordEvent, ref?: ChordEvent) =>
  ref &&
  c.start === ref.start &&
  c.duration === ref.duration &&
  c.symbol === ref.symbol &&
  Array.isArray(ref.pitches) &&
  c.pitches.length === ref.pitches.length &&
  c.pitches.every((m, j) => ref.pitches[j] === m);

function currentKeys(bar: Colour, origin: number, beat: number) {
  const p = bar.piano;
  if (p?.version !== 'keyboard-gestures-1' || !Array.isArray(p.keys) || p.keys.length !== 8) return false;
  return p.keys.every((cell, i) => {
    const at = origin + beat * (bar.start + i / 2);
    return Array.isArray(cell) && cell.length <= 8 && cell.every((item, j) => {
      if (!Array.isArray(item) || item.length !== 3) return false;
      const [key, w, ms] = item;
      return Number.isInteger(key) && key >= 36 && key <= 88 && Number.isInteger(w) && w > 0 &&
        (j ? w <= cell[j - 1][1] && !cell.slice(0, j).some(([m]) => m === key) : w === 100) &&
        (ms === null || (Number.isInteger(ms) && ms >= 0 && Math.abs(ms / 1000 - at) < .18 * beat + .04));
    });
  });
}

/** The observations belong to this bass and this chord clock, before any
 * arrangement transposition. Invalidate a local rest as well as a changed note. */
export function currentColours(source: ScoreProject, bass: ScorePart) {
  const data = source.source.analysis?.ensembleColours,
    grid = source.source.analysis?.rhythm;
  const bars = new Map<number, Colour>();
  if (
    !grid ||
    data?.version !== 'ensemble-colours-1' ||
    data.partId !== bass.id ||
    bass.roleSource === 'manual' ||
    data.bpm !== source.tempo ||
    data.bpm !== grid.bpm ||
    !Number.isFinite(data.offsetSeconds) ||
    data.offsetSeconds !== grid.offsetSeconds ||
    source.timeSignature.join('/') !== '4/4' ||
    (source.originalAudio && source.originalAudio.offsetSeconds !== data.offsetSeconds) ||
    !Array.isArray(data.bars) ||
    data.bars.length > source.measures
  )
    return bars;
  const linked = new Set(bass.notes.flatMap((n) => [n.slurTo, n.tieTo]));
  let last = -1;
  for (const bar of data.bars) {
    if (
      !bar ||
      !Number.isInteger(bar.start) ||
      bar.start % 4 !== 0 ||
      bar.start <= last ||
      bar.start >= source.measures * 4
    )
      return new Map<number, Colour>();
    const { start, pitches, chords } = bar;
    last = start;
    const inside = (n: { start: number; duration: number }) => n.start < start + 4 && ends(n) > start;
    const context = source.chords.filter(inside);
    if (
      !Array.isArray(chords) ||
      chords.length !== context.length ||
      !context.every((c, i) => sameChord(c, chords[i])) ||
      !Array.isArray(pitches) ||
      pitches.length !== 8 ||
      !pitches.every(
        (row) =>
          Array.isArray(row) &&
          row.length <= 7 &&
          new Set(row).size === row.length &&
          row.every((m) => Number.isInteger(m) && m >= 48 && m <= 88),
      ) ||
      !pitches.some((row) => row.length >= 3) ||
      !vocalAnchorsMatch(bass.notes, bar.bass, start, start + 4) ||
      (!bar.bass.length && !currentKeys(bar,grid.offsetSeconds,60/grid.bpm))
    )
      continue;
    if (
      bass.notes
        .filter(inside)
        .every(
          (n, i) =>
            n.origin === 'transcribed' &&
            n.midi !== null &&
            n.velocity > 0 &&
            n.velocity === bar.bass[i].velocity &&
            !n.lyric &&
            !n.vocalDelivery &&
            !n.sourceTuplet &&
            !n.ornament &&
            !n.graceBefore?.length &&
            !n.tieTo &&
            !n.slurTo &&
            !linked.has(n.id),
        )
    )
      bars.set(start, bar.piano && !currentKeys(bar, grid.offsetSeconds, 60 / grid.bpm)
        ? { ...bar, piano: undefined } : bar);
  }
  return bars;
}

/** Infer an arrival from changes at the same eighth in the bass and the
 * upper structure. A lone pluck isn't sufficient to move a harmony. */
export function supports(row: number[], root: number, quality: number[]) {
  return quality.filter((interval) => includesTone(row, root + interval)).length;
}

export function snap(n: { start: number }) {
  return Math.round(n.start * 2) / 2;
}

export type Move = { t: number; root: number; pitches: number[]; chord: ChordEvent };

export function harmonicSteps(bar: Colour, after?: Colour): Move[] {
  if (bar.pitches.filter((r) => new Set(r.map(pc)).size >= 3).length < 6) return [];
  const list: Move[] = [];
  for (const n of bar.bass) {
    const t = snap(n) - bar.start;
    if (t < 0 || t >= 4 || Math.abs(n.start - snap(n)) > 0.125 || n.duration < 0.8 || !n.midi) continue;
    const row = bar.pitches[t * 2];
    const chord = [...bar.chords, ...(after?.chords ?? [])].find(
      (c) => Math.abs(c.start - snap(n)) <= 0.5 && c.pitches.length >= 3 && pc(c.pitches[0] - n.midi!) === 0,
    );
    if (
      !chord ||
      !includesTone(chord.pitches, n.midi + 4) ||
      !includesTone(chord.pitches, n.midi + 7) ||
      supports(row, n.midi, [0, 2, 4, 7, 11]) < 3
    )
      continue;
    const segment = bar.pitches.slice(t * 2, t * 2 + 3);
    const pitches = [...new Set(segment.flat().map(pc))].filter(
      (m) => segment.filter((r) => includesTone(r, m)).length >= Math.min(2, segment.length),
    );
    if (
      t > 0 &&
      list.length &&
      !pitches.some((m) => !includesTone(bar.pitches[t * 2 - 1], m) && includesTone(chord.pitches, m))
    )
      continue;
    list.push({ t, root: n.midi, pitches, chord });
  }
  return list;
}
