import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS } from './vocalBreathing';

const EPS = 1e-6;
const end = (n: NoteEvent) => n.start + n.duration;
type Tone = NoteEvent & { midi: number };
const overlaps = (a: NoteEvent, b: NoteEvent) => a.start < end(b) - EPS && b.start < end(a) - EPS;

/** Replace only the occupied portion of a generated pad. Never cut a written
 * answer to make room for the pad, or leave an isolated sliver of the pad. */
function support(part: ScorePart, written: Tone[], below: Tone[], above: Tone[], minimum: number) {
  const retained: NoteEvent[] = [];
  for (const n of part.notes) {
    if (n.midi === null) continue;
    const reserved = [...written, ...below.filter(t => t.midi >= n.midi!),
      ...above.filter(t => t.midi <= n.midi!)].filter(t => overlaps(n, t)).sort((a,b) => a.start - b.start);
    if (!reserved.length) { retained.push(n); continue; }
    let start = n.start;
    const keep = (until: number) => {
      if (until - start < minimum - EPS) return;
      retained.push({ ...n, id: start === n.start ? n.id : `${n.id}-return-${retained.length}`,
        start, duration: until - start, ...(start > n.start ? { lyric: 'oo' } : {}) });
    };
    for (const r of reserved) {
      keep(r.start);
      start = Math.max(start, end(r));
    }
    keep(end(n));
  }
  part.notes = [...retained, ...written].sort((a,b) => a.start - b.start);
}

/** The lead staff can contain block chords in one XML voice AND independent
 * off-beat answers in another. Allocate actual sounding intervals, not voice
 * numbers. Return S2's reservations for the independent divisi phrase writer. */
export function splitWrittenVocals(project: ScoreProject, range: [number, number]) {
  const solo = project.parts.find(p => p.id === 'solo')!;
  const soprano = project.parts.find(p => p.id === 'voice-s')!;
  const alto = project.parts.find(p => p.id === 'voice-a')!;
  const notes = solo.notes.filter((n): n is Tone => n.midi !== null && n.velocity > 0)
    .sort((a,b) => a.start - b.start || b.midi - a.midi);
  const melody: Tone[] = [], second: Tone[] = [], first: Tone[] = [], middle: Tone[] = [];
  const lines = [first, second, middle];
  const ranges = [soprano.range!, range, alto.range!];
  let unmapped = 0;
  for (let i = 0; i < notes.length;) {
    const start = notes[i].start;
    const stack: Tone[] = [];
    while (i < notes.length && Math.abs(notes[i].start - start) < EPS) stack.push(notes[i++]);
    const held = melody.at(-1);
    if (!held || end(held) <= start + EPS || stack[0].midi >= held.midi) {
      if (held && end(held) > start + EPS) held.duration = start - held.start;
      melody.push({ ...stack.shift()!, voice: '1', staff: 1 });
    }
    // An octave double belongs to S2. When two or three lower notes sound,
    // put the upper colour in S1 and the lowest extra pitch in Alto.
    for (const [k, n] of stack.entries()) {
      const order = stack.length === 1 ? [1,0,2] : k === 0 ? [0,1,2] : [1,2,0];
      const available = order.filter(j => !lines[j].length || end(lines[j].at(-1)!) <= start + EPS);
      const choices = available.flatMap(j => {
        const [low, high] = ranges[j];
        const pitches = [];
        for (let m = low; m <= high; m++) if ((m - n.midi) % 12 === 0) pitches.push(m);
        return pitches.map(m => ({ j, m, cost: Math.abs(m - n.midi) + order.indexOf(j) * 2 }));
      }).sort((a,b) => a.cost - b.cost);
      if (!choices.length) { unmapped++; continue; }
      const { j, m } = choices[0];
      const previous = lines[j].at(-1);
      const entry = !previous || (start - end(previous)) * 60 >= MIN_BREATH_SECONDS * project.tempo;
      lines[j].push({ id: n.id, start, duration: n.duration, midi: m, sourceRef: n.sourceRef,
        ...(m === n.midi && !project.arrangement?.options.transpose ? { writtenPitch: n.writtenPitch } : {}),
        lyric: n.lyric || (entry ? 'oo' : undefined), velocity: n.velocity * .84, origin: 'arranged' });
    }
  }
  if (!first.length && !second.length && !middle.length) return { second, unmapped, count: 0 };
  const ids = new Set(melody.map(n => n.id));
  for (const n of melody) {
    if (n.tieTo && !ids.has(n.tieTo)) delete n.tieTo;
    if (n.slurTo && !ids.has(n.slurTo)) delete n.slurTo;
  }
  solo.notes = melody;
  solo.range = [Math.min(...melody.map(n => n.midi)), Math.max(...melody.map(n => n.midi))];
  const minimum = Math.max(.5, project.tempo * MIN_BREATH_SECONDS / 60);
  support(soprano, first, second, [], minimum);
  support(alto, middle, [], second, minimum);
  return { second, unmapped, count: first.length + second.length + middle.length };
}
