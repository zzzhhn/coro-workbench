import { vocalAnchorsMatch } from './independentVocals';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject, SourceInfo } from './types';
import { awkwardVocalLeap, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

type Bar = NonNullable<NonNullable<SourceInfo['analysis']>['comping']>['bars'][number];
type Accent = Bar['accents'][number];
type Span = { start: number; end: number };
const end = (n: { start: number; duration: number }) => n.start + n.duration;
const order = (a: NoteEvent, b: NoteEvent) => a.start - b.start;
const sounding = (n: NoteEvent): n is NoteEvent & { midi: number } => hasPitch(n) && n.velocity > 0;

// A rest is part of the pattern too. Retire an entire bar on an inserted
// note, a moved downbeat, an edited chord or a change of bass player.
export function currentBars(source: ScoreProject, bass: ScorePart) {
  const data = source.source.analysis?.comping, grid = source.source.analysis?.rhythm;
  if (data?.version !== 'detached-chords-1' || !grid || bass.id !== data.partId || bass.roleSource === 'manual' ||
      data.bpm !== grid.bpm || data.bpm !== source.tempo || !Number.isFinite(data.offsetSeconds) ||
      data.offsetSeconds !== grid.offsetSeconds || (source.originalAudio && data.offsetSeconds !== source.originalAudio.offsetSeconds) ||
      !Array.isArray(data.bars) || data.bars.length < 2 || data.bars.length > source.measures) return [];
  const notes = [...bass.notes].sort(order);
  const anchors = new Set(notes.flatMap(n => [n.tieTo, n.slurTo]));
  const accepted = data.bars.filter((bar, i) => {
    if (!bar || !Number.isInteger(bar.start / 4) || bar.start < 0 || bar.start >= 4*source.measures ||
        (i && !(bar.start > data.bars[i-1]?.start)) || !Array.isArray(bar.accents) || !Array.isArray(bar.chords)) return false;
    const { start, chords, accents } = bar, stop = start + 4;
    const local = source.chords.filter(c => c.start < stop && end(c) > start);
    if (local.length !== chords.length || local.some((c, j) => {
      const ref = chords[j];
      return !ref || c.start !== ref.start || c.duration !== ref.duration || c.symbol !== ref.symbol ||
        !Array.isArray(ref.pitches) || c.pitches.length !== ref.pitches.length || c.pitches.some((m,k) => m !== ref.pitches[k]);
    })) return false;
    if (accents.length < 2 || accents.length > 5 || !vocalAnchorsMatch(notes, accents, start, stop)) return false;
    const here = notes.filter(n => n.start < stop && end(n) > start);
    return here.some(n => n.start % 1) && here.every((n,j) => {
      const a = accents[j];
      const elapsed = (a.sourceEndMs - a.sourceStartMs) / 1000;
      return sounding(n) && n.origin === 'transcribed' && !n.tieTo && !n.slurTo && !anchors.has(n.id) &&
        !n.lyric && !n.sourceTuplet && !n.ornament && !n.graceBefore?.length && n.velocity === a.velocity &&
        n.start >= start && end(n) <= stop && n.duration > 0 && n.duration <= .75 && Number.isInteger(n.start * 4) &&
        (!j || n.start - here[j-1].start >= .75) && Number.isInteger(a.sourceStartMs) && a.sourceStartMs >= 0 &&
        Number.isInteger(a.sourceEndMs) && elapsed >= .12 && elapsed <= .75 * 60 / grid.bpm &&
        Math.abs(a.sourceStartMs / 1000 - grid.offsetSeconds - n.start * 60 / grid.bpm) <= .08 &&
        Array.isArray(a.pitches) && a.pitches.length >= 2 && a.pitches.length <= 5 &&
        a.pitches.every(m => Number.isInteger(m) && m >= 48 && m <= 88) &&
        new Set(a.pitches.map(m => m % 12)).size === a.pitches.length;
    });
  });
  return accepted.length >= 2 ? accepted : [];
}

type Seat = { part: ScorePart; rank: number; center: number; range: [number, number]; kept: NoteEvent[] };
type Fixed = { note: NoteEvent & { midi: number }; rank: number };
type Shape = { notes: NoteEvent[]; cost: number };

// Keep the bass rhythm, but do not double each low root automatically. Use
// the strongest measured colours under the solo, folding by whole octaves
// only. These syllables are an arrangement, never attributed to the singer.
function shapes(bar: Bar, a: Accent, voices: Seat[], fixed: Fixed[], transpose: number) {
  const duration = Math.min(.5, bar.start + 4 - a.start);
  if (duration < .5) return [];
  const peers = fixed.filter(v => v.note.start < a.start + duration && end(v.note) > a.start);
  const chord = bar.chords.find(c => c.start <= a.start && end(c) >= a.start + duration);
  const pcs = a.pitches.map(m => (m + transpose) % 12);
  // A quiet third may be masked by the attack. It must be in the chord
  // AND present twice in this bar over exactly the same bass and chord.
  const support = new Map<number, number>();
  for (const hit of bar.accents) {
    if (hit.midi !== a.midi || (chord && (hit.start < chord.start || hit.start >= end(chord)))) continue;
    for (const m of hit.pitches) {
      const pc = (m + transpose) % 12;
      support.set(pc, (support.get(pc) ?? 0) + 1);
    }
  }
  const choices = voices.map(({part, rank, center, range}) => {
    const options: Shape[] = [];
    for (let pitch = range[0]; pitch <= range[1]; pitch++) {
      const index = pcs.indexOf(pitch % 12), times = support.get(pitch % 12) ?? 0;
      const consonant = chord?.pitches.some(m => (m + transpose - pitch) % 12 === 0);
      if (index < 0 && !(times >= 2 && consonant)) continue;
      let cost = .48 * Math.abs(pitch - center) + (index < 0 ? 2.3 : .47 * index);
      if (index === 0 && part.id === 'voice-s') cost -= 1.6;
      if (!consonant && index > 1 && times < 2) cost += 2.2;
      for (const {note, rank: other} of peers) {
        const distance = Math.abs(pitch - note.midi);
        if ((other >= 0 && (rank - other) * (pitch - note.midi) > 0) || distance === 1) cost = Infinity;
        if (distance % 12 === 1 || distance % 12 === 11) cost += distance === 13 ? 6 : .75;
        if (distance % 12 === 0) cost += other < 0 ? (distance ? .55 : 1.1) : 2.4;
      }
      if (!Number.isFinite(cost)) continue;
      const strong = !Number.isInteger(a.start);
      // The upper notes belong to the section. An idle second singer can
      // rejoin in unison. The tenor's pulse stays with that one singer.
      const note: NoteEvent = { id: 'chop-' + part.id + '-' + a.start, start: a.start, duration, midi: pitch,
        origin: 'arranged', ...(part.id === 'voice-t' ? {vocalTask: 'inner-pulse'} : {}),
        velocity: Math.min(.69, .24 + a.velocity * (strong ? .47 : .39)),
        lyric: part.id === 'voice-t' ? (strong ? 'dm' : 'Dum') : strong ? 'ba' : 'Da' };
      options.push({ notes:[note], cost });
    }
    return options;
  });
  let stacks: Shape[] = [{ notes:[], cost:0 }];
  for (const options of choices) {
    stacks = stacks.flatMap(({notes,cost}) => options.flatMap(o => {
      const low = o.notes[0].midi!, gap = notes.length ? notes.at(-1)!.midi! - low : 5;
      if (gap < 3 || gap > 10 || notes.some(n => [1,11].includes((n.midi! - low) % 12))) return [];
      const doubling = notes.some(n => (n.midi! - low) % 12 === 0);
      return [{ notes: notes.concat(o.notes), cost: cost + o.cost + .22*Math.abs(gap-5) + (doubling ? 4 : 0) }];
    }));
  }
  return stacks.sort((x,y) => x.cost-y.cost).slice(0,24);
}

// Choose a path through the whole gesture, including the previous release
// and the next entrance. A safe chord in isolation can strand one singer.
function phrase(bar: Bar, voices: Seat[], fixed: Fixed[], transpose: number, seconds: (beat: number) => number) {
  const bridge = (a: NoteEvent | undefined, b: NoteEvent | undefined, i: number) => {
    if (!a || !b) return 0;
    const rest = b.start - end(a), air = seconds(b.start) - seconds(end(a));
    if (rest < 0 || awkwardVocalLeap(voices[i].part, a, b, rest, air, 4)) return Infinity;
    const delta = Math.abs(a.midi! - b.midi!);
    if (a.start >= bar.start && b.start < bar.start + 4 && delta > 7) return Infinity;
    return air > 1.2 ? 0 : .12 * delta + 1.15 * Math.max(0, delta - 4);
  };
  const before = voices.map(v => v.kept.filter(n => sounding(n) && end(n) <= bar.start).at(-1));
  const after = voices.map(v => v.kept.find(n => sounding(n) && n.start >= bar.start + 4));
  let paths: { line: Shape[]; cost: number }[] = [{line:[], cost:0}];
  for (const accent of bar.accents) {
    paths = shapes(bar, accent, voices, fixed, transpose).flatMap(shape => {
      let best = Infinity, line: Shape[] = [];
      for (const prev of paths) {
        const last = prev.line.at(-1)?.notes ?? before;
        const cost = shape.notes.reduce((sum,n,i) => sum + bridge(last[i], n, i), prev.cost + shape.cost);
        if (cost < best) { best = cost; line = prev.line; }
      }
      return Number.isFinite(best) ? [{ line: [...line, shape], cost: best }] : [];
    });
    if (!paths.length) return;
  }
  for (const path of paths) path.cost += path.line.at(-1)!.notes.reduce((sum,n,i) => sum + bridge(n, after[i], i), 0);
  const result = paths.sort((a,b) => a.cost - b.cost)[0];
  if (result && Number.isFinite(result.cost)) return result.line;
}

export function writeDetachedChords(source: ScoreProject, p: ScoreProject, bass: ScorePart,
    flexible: Map<NoteEvent, number>, protectedSpans: Span[]) {
  const bars = currentBars(source, bass);
  if (!bars.length) return;
  const {options, report} = p.arrangement!;
  const {seconds} = scoreClock(p);
  const limit = phraseLimitSeconds(options.difficulty);
  let attacks = 0;
  for (const bar of bars) {
    const a = bar.start, b = a+4;
    if (protectedSpans.some(r => r.start < b && r.end > a)) continue;
    const fixed: Fixed[] = [], free: Seat[] = [];
    const kept = new Map<ScorePart, NoteEvent[]>();
    p.parts.forEach((part, rank) => {
      if (part.role === 'percussion') return;
      const here = part.notes.filter(n => n.start < b && end(n) > a);
      const choir = part.role === 'harmony' && /^voice-([sa]2?|t)$/.test(part.id);
      if (choir && here.every(n => flexible.has(n) && n.start >= a && end(n) <= b)) {
        const outside = part.notes.filter(n => !here.includes(n));
        kept.set(part, outside);
        const group = part.id === 'voice-s' ? 'S' : part.id === 'voice-a' ? 'A' : part.id === 'voice-t' ? 'T' : undefined;
        if (!group) return;
        const range = options.ensemble?.ranges?.[group] ?? part.range;
        // Place the short chords in the lower third of each comfortable
        // range. Leave the top of the section free for an answering line.
        if (range) free.push({ part, rank, range, center: range[0]+(range[1]-range[0])/3, kept: outside });
      } else for (const note of here.filter(sounding)) fixed.push({note, rank: part.role === 'lead' ? -1 : rank});
    });
    if (free.length < 2) continue;
    const groups = free.length === 3 ? [free, [free[0],free[2]], free.slice(0,2), free.slice(1)] : [free];
    for (const group of groups) {
      const path = phrase(bar, group, fixed, options.transpose, seconds);
      if (!path) continue;
      const lines = group.map((voice,i) => voice.kept.concat(path.map(s => s.notes[i])).sort(order));
      if (lines.some(line => vocalPhrases(line, seconds).some(r => r.start < b && r.end > a &&
          seconds(r.end) - seconds(r.start) > limit + 1e-6))) continue;
      // Commit the entire group together. An independent reply, tied tail
      // or recorded line was never in the disposable pad set.
      kept.forEach((line,part) => { part.notes = line; });
      group.forEach((voice,i) => { voice.part.notes = lines[i]; });
      attacks += path.length;
      break;
    }
  }
  if (attacks) report.changes.push('伴奏里有 ' + attacks + ' 次短和弦与低音同起，按这些起音和空隙给合唱写了短句。');
}
