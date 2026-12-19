import { parseChord } from './chordSymbols';
import { beatsPerBar, keyPitchNames, normalizeKey } from './music';
import type { ChordEvent, NoteEvent, ScorePart, ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';

const active = (n: NoteEvent) => n.midi !== null && n.velocity > 0;

/** Explicit human-assigned lines are score material. Do not elevate a
 * separated stem, an unconfirmed singer, or a model's harmony guess. */
export function writtenAnswers(p: ScoreProject, leadId: string) {
  return p.parts.filter(
    (v) => v.id !== leadId && v.role === 'harmony' && v.roleSource === 'manual' && v.notes.some(active),
  );
}

export function vocalSketch(p: ScoreProject, leadId: string) {
  return (
    p.source.kind !== 'audio' &&
    !p.chords.length &&
    writtenAnswers(p, leadId).length > 0 &&
    p.parts.every(
      (v) =>
        v.id === leadId ||
        v.role === 'percussion' ||
        (v.role === 'harmony' && v.roleSource === 'manual') ||
        !v.notes.some(active),
    )
  );
}

function palette(key: string) {
  const k = normalizeKey(key);
  const minor = k.endsWith('m');
  const names = keyPitchNames(k);
  const tonic = parseChord(k)!.pitches[0] % 12;
  const degrees = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const scale = degrees.map((d) => (d + tonic) % 12);
  return scale.flatMap((root, i) => {
    const third = (scale[(i + 2) % 7] - root + 12) % 12;
    const fifth = (scale[(i + 4) % 7] - root + 12) % 12;
    const seventh = (scale[(i + 6) % 7] - root + 12) % 12;
    const suffixes = fifth === 6 ? ['dim'] : third === 3 ? ['m', 'm7'] : ['', seventh === 10 ? '7' : 'maj7'];
    if (minor && degrees[i] === 7) suffixes.push('7');
    return suffixes.map((suffix) => {
      const { symbol, pitches } = parseChord(names[root] + suffix)!;
      return {
        symbol,
        pitches,
        root,
        pcs: pitches.map((m) => m % 12),
        tonic: i === 0,
        chromatic: minor && suffix === '7',
      };
    });
  });
}

// A hypothesis only for unaccompanied guides. Never replace a chord sheet,
// fill an intentional N.C., or borrow the accompaniment from a recording.
export function sketchHarmony(p: ScoreProject, lead: ScorePart): ChordEvent[] {
  if (!vocalSketch(p, lead.id)) return [];
  const candidates = palette(p.key);
  const bar = beatsPerBar(p);
  const histogram = Array.from({ length: p.measures }, () => Array<number>(12).fill(0));
  for (const v of [lead, ...writtenAnswers(p, lead.id)]) {
    for (const n of v.notes) {
      if (!active(n) || !hasPitch(n)) continue;
      const end = n.start + n.duration;
      for (let i = Math.floor(n.start / bar); i < p.measures && i * bar < end - 1e-6; i++) {
        const length = Math.min(end, (i + 1) * bar) - Math.max(i * bar, n.start);
        const accent = n.start <= i * bar + 1e-5 ? 1.35 : 1;
        histogram[i][n.midi % 12] += length * accent * (v === lead ? 1 : 1.15);
      }
    }
  }
  const spans = histogram.flatMap((h, i) => (h.some((n) => n > 0) ? [{ h, i }] : []));
  if (!spans.length) return [];
  type Cell = { cost: number; parent: number };
  const path: Cell[][] = [];
  for (const [row, { h, i }] of spans.entries()) {
    const mass = h.reduce((a, b) => a + b, 0);
    const fresh = !row || i > spans[row - 1].i + 1;
    path.push(
      candidates.map((c) => {
        const colours = c.pcs.length > 3;
        const weight = h.reduce((s, w, pc) => {
          if (c.pcs.includes(pc)) return s;
          const rub = c.pcs.some((x) => (x - pc + 12) % 12 === 1 || (pc - x + 12) % 12 === 1);
          return s + w * (rub ? 1.55 : 0.9);
        }, 0);
        const unsupported = colours && !h[c.pcs[3]];
        const local =
          (weight / Math.max(1, mass)) * 5 +
          (colours ? 0.17 : 0) +
          (unsupported ? 1 : 0) +
          (c.chromatic && !h[c.pcs[1]] ? 2 : 0) +
          (c.pcs[2] === (c.root + 6) % 12 ? 0.48 : 0) -
          (c.tonic ? (fresh || row === spans.length - 1 ? 0.43 : 0.08) : 0);
        if (!row) return { cost: local, parent: -1 };
        let cost = Infinity,
          parent = 0;
        for (const [j, prev] of path[row - 1].entries()) {
          const left = candidates[j];
          const motion = (c.root - left.root + 12) % 12;
          const common = c.pcs.filter((pc) => left.pcs.includes(pc)).length;
          const join = !motion
            ? left.symbol === c.symbol
              ? 0
              : 0.18
            : (motion === 5 ? 0.08 : 0.33) + (2 - common) * 0.07;
          const price = prev.cost + (fresh ? 0 : join);
          if (price < cost) {
            cost = price;
            parent = j;
          }
        }
        return { cost: cost + local, parent };
      }),
    );
  }
  const last = path.at(-1)!;
  let choice = last.reduce((a, b, j) => (b.cost < last[a].cost ? j : a), 0);
  const chords: ChordEvent[] = [];
  for (let i = path.length - 1; i >= 0; i--) {
    const { symbol, pitches } = candidates[choice];
    chords.push({ start: spans[i].i * bar, duration: bar, symbol, pitches: [...pitches] });
    choice = path[i][choice].parent;
  }
  return chords.reverse();
}
