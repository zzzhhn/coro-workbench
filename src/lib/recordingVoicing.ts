import type { NoteEvent, ScorePart } from './types';
import { awkwardVocalLeap } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

type Pitch = NoteEvent & { midi: number };
type Event = {
  n: Pitch;
  part: ScorePart;
  i: number;
  choices: number[];
  seventh?: number;
  peers: { note: Pitch; index: number; bass?: boolean }[];
  sustained?: boolean;
  legato?: boolean;
  prev?: NoteEvent;
  next?: NoteEvent;
};
type Path = { cost: number; pitches: Map<NoteEvent, number> };
const end = (n: NoteEvent) => n.start + n.duration;
const overlap = (a: NoteEvent, b: NoteEvent) => Math.min(end(a), end(b)) - Math.max(a.start, b.start);
const eps = 1e-6;

// Moving an alto down to the next chord tone can require moving the tenor
// first. Compare complete voicings, including the two outside joins of
// each singer. The reserved lines and the rhythm are never variables.
function spread(group: Event[], featured: Set<Pitch>, seconds: (beat: number) => number) {
  const pending = new Set<NoteEvent>(group.map(e => e.n));
  let paths: Path[] = [{ cost: 0, pitches: new Map() }];
  for (const { n, i, part, choices, prev, next, peers, seventh, sustained, legato } of group) {
    pending.delete(n);
    const extended: Path[] = [];
    for (const path of paths) {
      pitches: for (const midi of choices) {
        const trial = { ...n, midi };
        let cost = path.cost + .19 * Math.abs(midi - n.midi);
        if (legato && part.range) {
          const [lo, hi] = part.range;
          const edge = Math.max(0, 3 - Math.min(midi - lo, hi - midi));
          cost += edge * edge * .25 * n.duration;
        }
        // A quiet seventh in a written major chord can disappear when
        // the root is cheaper to double. Give it room at the top, but
        // never through a soloist or a neighbouring semitone.
        if (part.id === 'voice-s' && midi % 12 === seventh) cost -= 4;
        for (const neighbour of [prev, next]) {
          if (!neighbour || !hasPitch(neighbour) || pending.has(neighbour)) continue;
          const other = { ...neighbour, midi: path.pitches.get(neighbour) ?? neighbour.midi };
          const [a,b] = neighbour === prev ? [other, trial] : [trial, other];
          const gap = seconds(b.start) - seconds(end(a));
          if (awkwardVocalLeap(part, a, b, b.start - end(a), gap, 4)) continue pitches;
          const step = Math.abs(a.midi - b.midi);
          if (gap < .6) cost += .18 * step + .65 * Math.max(0, step - 5);
          if (legato && gap < 1.2) cost += .55 * Math.max(0, step - 4) ** 2;
        }
        for (const { note, index, bass } of peers) {
          if (pending.has(note)) continue;
          const span = overlap(n, note);
          if (span <= eps) continue;
          const other = path.pitches.get(note) ?? note.midi;
          const distance = Math.abs(other - midi);
          if (distance === 1 || (featured.has(note) && midi >= other)) continue pitches;
          if (index >= 0 && (index - i) * (other - midi) > 0) {
            // A passing answer may already cross a long pad. Do not lose
            // an entire chord to avoid the crossing, or introduce a new one.
            if (!legato || (index - i) * (note.midi - n.midi) <= 0) continue pitches;
            cost += 32 * span;
          }
          const weight = legato ? span : Math.min(1, span);
          // In a sustained chord prefer three different colours to three
          // singers on two. The bass and the solo have their own jobs.
          // Do not reclaim a pitch reserved for an independent entry
          // just to avoid an octave doubling elsewhere in a long chord.
          if (legato && !distance && note.vocalTask === 'countervoice' && note.midi !== n.midi) continue pitches;
          if (sustained && index >= 0 && !bass && distance % 12 === 0)
            cost += (distance ? (legato ? 10 : 6) : 15) * weight;
          else if (!distance) cost += (index === -1 ? (legato ? 3 : 12) : legato && bass ? 4 : 9) * weight;
          else if (distance % 12 === 0) cost += .9 * weight;
          else if (distance % 12 === 11 && Math.max(other, midi) % 12 === seventh) cost += .3 * weight;
          else if ([1,11].includes(distance % 12)) cost += (distance <= 13 ? 10 : 1.5) * weight;
          if (index === i - 1 && distance > 9) cost += (distance - 9) * weight;
        }
        extended.push({ cost, pitches: new Map(path.pitches).set(n, midi) });
      }
    }
    if (!extended.length) return;
    paths = extended.sort((a, b) => a.cost - b.cost).slice(0, 48);
  }
  for (const [note, midi] of paths[0].pitches) note.midi = midi;
}

export function spreadUnderMelody(events: Event[], featured: Set<Pitch>, seconds: (beat: number) => number) {
  const vowels = events.filter(e => e.choices.length && (e.sustained ||
    e.peers.some(r => featured.has(r.note) && overlap(e.n, r.note) > eps)))
    .sort((a, b) => a.n.start - b.n.start || a.i - b.i);
  let group: Event[] = [], stop = -Infinity;
  for (const event of vowels) {
    if (group.length && (event.n.start >= stop - eps ||
        (event.sustained && event.n.start >= group[0].n.start + (event.legato ? 8 : 4)))) {
      spread(group, featured, seconds);
      group = [];
      stop = -Infinity;
    }
    group.push(event);
    stop = Math.max(stop, end(event.n));
  }
  if (group.length) spread(group, featured, seconds);
}
