import type { ChordEvent, ScoreProject } from './types';
import { ends, includesTone, pc, snap, type Colour } from './recordingColours';
import { touching, type Phrase } from './choirGesture';
import { hasPitch } from './vocalDelivery';

// A bass player can articulate a repeated subdivision under a held pad.
// Find recurring cells from actual attacks; a missing stroke in a different
// bar never gets inferred from the majority. Only the new response is snapped.
function cells(colours: Colour[]) {
  const families = new Map<string, { bar: Colour; beats: number[] }[]>();
  for (const bar of colours) {
    const pulses = new Set<number>();
    for (const n of bar.bass) {
      if (n.duration < .25 || n.velocity < .44 || n.start < bar.start) continue;
      const at = Math.abs(snap(n) - n.start) <= .125 ? snap(n) : Math.round(n.start * 4) / 4;
      if (Math.abs(n.start - at) <= .125 && at + .5 <= bar.start + 4) pulses.add(at);
    }
    for (const a of pulses) for (const b of pulses) {
      const step = b - a, c = b + step;
      if (a <= bar.start || step < .5 || step > 1 || !pulses.has(c) ||
          [a,b,c].every(Number.isInteger)) continue;
      const key = [a - bar.start, step].join(':');
      if (!families.has(key)) families.set(key, []);
      families.get(key)!.push({ bar, beats: [a,b,c] });
    }
  }
  return [...families.values()].filter(group => group.length >= 3).sort((a,b) => b.length - a.length);
}

// A coarse chord symbol may omit a sounding extension. Require it to ring
// through consecutive windows here and over the same harmony in two other
// statements. One statement must support the voice's octave or lower:
// recurring high partials alone don't justify adding a chord tone.
function recurringColour(group: ReturnType<typeof cells>[number], bar: Colour, local: ChordEvent,
  at: number, duration: number, m: number) {
  if (local.pitches.some(v => [1,11].includes(pc(v-m)))) return false;
  let count = 0, grounded = false, here = false;
  for (const { bar: b } of group) {
    const t = b.start + at - bar.start;
    const chord = b.chords.find(c => c.start <= t && ends(c) >= t + duration);
    if (!chord || !local.pitches.every(v => includesTone(chord.pitches, v))) continue;
    const heard = b.pitches.map((row, i) => {
      const x = b.start + i / 2;
      return x >= chord.start && x + .5 <= ends(chord) && includesTone(row, m);
    });
    let supported = false;
    for (const [i, hit] of heard.entries()) {
      const x = b.start + i / 2;
      if (!hit || !(heard[i-1] || heard[i+1]) || x >= t + duration || x + .5 <= t) continue;
      supported = true;
      if (b.pitches[i].some(v => v <= m && pc(v - m) === 0)) grounded = true;
    }
    if (supported) {
      count++;
      if (b === bar) here = true;
      if (here && grounded && count >= 3) return true;
    }
  }
  return false;
}

// Borrow the pulse, not the bass pitch. Each answer must be supported by
// the upper spectrum in its own window, and fit the whole sounding chord.
export function answerMotifs(p: ScoreProject, stage: Phrase, colours: Colour[]) {
  const range = stage.range('s2');
  if (!range) return;
  const solo = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(n => n.velocity > 0));
  const used = new Set<number>();
  for (const family of cells(colours)) for (const { bar, beats } of family) {
    const start = beats[0], stop = beats[2] + .5;
    if (used.has(bar.start) || !solo.some(n => hasPitch(n) && touching(n, bar.start, start)) ||
        solo.some(n => n.vocalDelivery === 'spoken' && touching(n, start, stop))) continue;
    const line = stage.phrase(start, stop - start, 'motif', []);
    if (!line || line.intersects('s2', 0, stop - start).length) continue;
    const top = line.intersects('s', 0, stop - start).filter(hasPitch);
    if (!top.some(n => n.start <= start && ends(n) >= stop && !n.vocalTask)) continue;
    let paths = [{ cost: 0, pitches: [] as number[] }];
    for (const [i, at] of beats.entries()) {
      const duration = (beats[i+1] ?? stop) - at;
      const chord = bar.chords.find(c => c.start <= at && ends(c) >= at + duration);
      if (!chord) { paths = []; break; }
      const rows = bar.pitches.slice(Math.floor((at - bar.start) * 2), Math.ceil((at + duration - bar.start) * 2));
      const lower = (['a', 'a2', 't', 'b'] as const).flatMap(d => line.intersects(d, at - start, duration).filter(hasPitch));
      const melody = solo.filter(hasPitch).filter(n => touching(n, at, at + duration));
      const next: typeof paths = [];
      for (let m = range[0]; m <= range[1]; m++) {
        const unshifted = m - stage.shift;
        if (top.some(n => n.midi - m < 2 || n.midi - m > 10) ||
            lower.some(n => m - n.midi < 2 || m - n.midi === 13) ||
            melody.some(n => Math.abs(m - n.midi) <= 1 || Math.abs(m - n.midi) === 13)) continue;
        const rank = Math.min(...rows.map(row => row.findIndex(t => pc(t - unshifted) === 0)).filter(j => j >= 0));
        if (!Number.isFinite(rank)) continue;
        const extension = !includesTone(chord.pitches, unshifted);
        if (extension && !recurringColour(family, bar, chord, at, duration, unshifted)) continue;
        const local = .15 * rank + (lower.some(n => pc(m - n.midi) === 0) ? 1 : 0) + (extension ? .4 : 0);
        for (const path of paths) {
          const jump = i ? Math.abs(m - path.pitches[i-1]) : 0;
          if (jump > 5) continue;
          const cost = path.cost + local + .35 * jump + (i && !jump ? 1 : 0);
          next.push({ cost, pitches: [...path.pitches, m] });
        }
      }
      paths = next;
      if (!paths.length) break;
    }
    const best = paths.filter(r => new Set(r.pitches).size > 1).sort((a,b) => a.cost-b.cost)[0];
    if (!best) continue;
    const set = beats.every((at,i) => line.put('s2', at - start, best.pitches[i], (beats[i+1] ?? stop) - at, 'da'));
    if (set && line.commit(beats.length)) used.add(bar.start);
  }
  if (used.size) p.arrangement!.report.changes.push('S2 在女高长音下，沿用低音的切分和伴奏的和弦音唱了 ' + used.size + ' 处回答。');
}
