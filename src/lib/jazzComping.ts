import type { GroupPlan, readPhraseGroove } from './phraseGroove';
import { parseChord } from './chordSymbols';
import type { ArrangementSectionPlan, ChordEvent, NoteEvent, ScoreProject } from './types';

const eps = 1e-6;
const pc = (n: number) => ((n % 12) + 12) % 12;
const finish = (n: NoteEvent) => n.start + n.duration;
const inside = (t: number, a: number, b: number) => t >= a - eps && t < b - eps;
export interface JazzSlot extends ChordEvent {
  section: ArrangementSectionPlan;
  end: number;
  bassPc: number;
  root: number;
}
type Groove = ReturnType<typeof readPhraseGroove>;
type Form = 'S' | 'A' | 'T' | 'B';
type ChordStroke = JazzSlot & {
  group?: GroupPlan;
  target: number;
  lift: boolean;
  cadence: boolean;
  opening: boolean;
};
type Notes = Record<Form, NoteEvent[]>;
type Pulse = { beat: number; pitches: number[] };

// An offbeat melody, an arpeggio or a named guitar track alone isn't comping.
// Use one coherent instrumental pulse stream, never the singer's syllables.
export function readComping(source: ScoreProject, leadId: string) {
  if (source.timeSignature[0] !== 4 || source.timeSignature[1] !== 4) return;
  let best: { id: string; pulses: Pulse[]; weight: number } | undefined;
  for (const part of source.parts) {
    if (part.id === leadId || part.role !== 'instrument') continue;
    const events = new Map<number, Set<number>>();
    for (const note of part.notes) {
      if (note.midi === null || note.velocity <= 0) continue;
      const beat = Math.round(note.start * 4) / 4;
      if (Math.abs(note.start - beat) > 0.055) continue;
      const group = events.get(beat) ?? new Set<number>();
      group.add(note.midi);
      events.set(beat, group);
    }
    const pulses = [...events]
      .sort(([a], [b]) => a - b)
      .map(([beat, tones]) => ({ beat, pitches: [...tones].sort((a, b) => a - b) }));
    const chords = pulses.filter((p) => new Set(p.pitches.map(pc)).size >= 2);
    const weak = chords.filter((p) => !Number.isInteger(p.beat));
    const bars = new Set(weak.map((p) => Math.floor(p.beat / 4))).size;
    if (
      bars < Math.max(2, source.measures * 0.25) ||
      weak.length < bars * 1.5 ||
      weak.length < chords.length * 0.35
    )
      continue;
    const weight = bars * 4 + weak.length;
    if (!best || weight > best.weight) best = { id: part.id, pulses, weight };
  }
  return best;
}

// Keep bass-only changes separate. A short slash bass does not force the
// entire choir to re-articulate the same upper harmony.
function upperWindows(slots: JazzSlot[]) {
  const result: JazzSlot[] = [];
  for (const slot of slots) {
    const prev = result.at(-1);
    const shape = (s: JazzSlot) => s.symbol.replace(/\/[A-G][b#]?$/, '');
    if (
      prev &&
      Math.abs(prev.end - slot.start) < eps &&
      shape(slot) === shape(prev) &&
      prev.section.id === slot.section.id &&
      Math.floor(prev.start / 4) === Math.floor(slot.start / 4) &&
      prev.pitches.every((n) => slot.pitches.some((m) => pc(m) === pc(n)))
    ) {
      prev.end = slot.end;
      prev.duration = prev.end - prev.start;
    } else result.push({ ...slot });
  }
  return result;
}

function strokes(slots: JazzSlot[], pulses: Pulse[], lead: NoteEvent[], easy: boolean, groove?: Groove) {
  const windows = upperWindows(slots);
  const rows: ChordStroke[] = [];
  const heard = new Set<string>();
  for (const [i, w] of windows.entries()) {
    const next = windows[i + 1];
    for (let start = w.start; start < w.end - eps;) {
      const end = Math.min(w.end, (Math.floor(start / 4) + 1) * 4);
      const { section } = w;
      const vocals = lead.filter((n) => n.start < end - eps && finish(n) > start + eps);
      const busy = vocals.filter((n) => n.start >= start).length >= 5;
      const answer =
        vocals.length === 0 || vocals.some((n) => Math.min(finish(n), end) - Math.max(n.start, start) >= 1.5);
      const space = section.texture === 'sparse' || section.kind === 'outro';
      const lift = section.energy >= 4 || section.kind === 'chorus';
      const cadence = end === w.end && (!next || next.start > end + eps || section.id !== next.section.id);
      const attacks = pulses.filter(
        (p) => inside(p.beat, start, end) && p.pitches.length >= 2 && end - p.beat >= 0.5 - eps,
      );
      const off = attacks.filter((p) => !Number.isInteger(p.beat)).map((p) => p.beat);
      const pattern = JSON.stringify([
        w.symbol,
        off.map((t) => t - start),
        vocals.map((n) => [n.start - start, n.midi]),
      ]);
      const returnLine = heard.has(pattern);
      heard.add(pattern);
      // Leave a pocket after the bass attack. Subselect actual strokes by their
      // separation, lyric clearance and the location of the next phrase.
      const first = off.find((t) => t - start <= 1 + eps) ?? attacks[0]?.beat ?? start;
      const group = groove?.plan(
        start,
        end,
        lead,
        easy,
        (section.startBar - 1) * 4,
        (section.startBar - 1 + section.bars) * 4,
      );
      const hits = group?.hits ?? [first];
      const limit =
        space || (cadence && end - start < 3)
          ? 1
          : easy || (busy && !lift)
            ? 2
            : (lift && section.energy >= 4) || (answer && returnLine)
              ? 4
              : lift || answer || returnLine
                ? 3
                : 2;
      const spacing = easy ? 1 : 0.75;
      while (!group && hits.length < limit) {
        let best = -Infinity,
          pick: number | undefined;
        for (const t of off) {
          const distance = Math.min(...hits.map((h) => Math.abs(t - h)));
          if (t < first || distance < spacing - eps) continue;
          const clash = vocals.some((n) => Math.abs(n.start - t) < 0.12);
          const room = !vocals.some((n) => n.start <= t && finish(n) > t);
          const pickup = end - t < 0.75 && lead.some((n) => inside(n.start, end - 0.5, end + 0.25));
          const score =
            Math.min(distance, 1.75) +
            (room ? 0.45 : 0) -
            (clash ? 0.65 : 0) -
            (pickup ? 0.85 : 0) +
            (returnLine ? (t - start) / 5 : (end - t) / 6);
          if (score > best) {
            best = score;
            pick = t;
          }
        }
        if (pick === undefined) break;
        hits.push(pick);
      }
      hits.sort((a, b) => a - b);
      const rise = (vocals.at(-1)?.midi ?? 0) - (vocals[0]?.midi ?? 0);
      for (const [j, at] of hits.entries()) {
        const until = hits[j + 1] ?? end;
        const contour = hits.length === 1 ? 0 : j / (hits.length - 1);
        const direction = rise > 0 ? -1 : 1;
        const target =
          (lift ? 71 : 69) +
          (returnLine && lift ? 1 : 0) +
          (answer || lift ? direction * (contour - 0.5) * 5 : 0);
        // The guitar may omit a fifth. It can be a passing voice on a later
        // stroke, leaving the first statement of the extensions intact.
        const fifth = pc(w.root + 7);
        const fill =
          !group?.lowHits &&
          j > 0 &&
          !easy &&
          !w.pitches.some((n) => pc(n) === fifth) &&
          parseChord(w.symbol)?.pitches.some((n) => pc(n) === fifth);
        rows.push({
          ...w,
          group,
          pitches: fill ? [...w.pitches, 48 + fifth] : w.pitches,
          start: at,
          end: until,
          duration: until - at,
          target,
          lift,
          cadence: cadence && j === hits.length - 1,
          opening: j === 0,
        });
      }
      start = end;
    }
  }
  return rows;
}

function add(
  notes: Notes,
  voice: Form,
  start: number,
  end: number,
  midi: number,
  word: string,
  gain: number,
) {
  if (end - start < 0.5 - eps) return;
  notes[voice].push({
    id: 'comp-' + voice + '-' + notes[voice].length,
    origin: 'arranged',
    start,
    duration: end - start,
    midi,
    lyric: word,
    velocity: Math.min(0.82, gain),
  });
}

function bassLine(
  notes: Notes,
  slots: JazzSlot[],
  pulses: Pulse[],
  bass: number[],
  easy: boolean,
  transpose: number,
  lead: NoteEvent[],
  rows: ChordStroke[],
) {
  for (const [i, w] of slots.entries()) {
    const conflicts = (pitch: number) =>
      lead.some(
        (n) => n.start < w.end - eps && finish(n) > w.start + eps && Math.abs(n.midi! - pitch) === 13,
      );
    // Keep the chromatic bass approach in register. An octave displacement
    // to escape a passing ninth can create two much harder leaps.
    const root = bass[i];
    const next = slots[i + 1];
    const fifth = pc(w.root + 7);
    const canMove = w.bassPc === w.root && parseChord(w.symbol)?.pitches.some((n) => pc(n) === fifth);
    const options = [root - 5, root + 7].filter((n) => n >= 40 && n <= 52 && !conflicts(n));
    const gain = 0.44 + w.section.energy * 0.053;
    for (let from = w.start; from < w.end - eps;) {
      const end = Math.min(w.end, (Math.floor(from / 4) + 1) * 4);
      const local = pulses.filter(
        (p) =>
          inside(p.beat, from, end) && p.pitches.length === 1 && pc(p.pitches[0] + transpose) === w.bassPc,
      );
      const exchange = rows.find((r) => r.opening && r.group?.lowHits && inside(r.start, from, end));
      if (exchange && exchange.end <= end && w.section.bass !== 'sustain' && w.section.kind !== 'outro') {
        const attacks = [
          from,
          ...exchange.group!.lowHits!.filter(
            (t) => t >= from + 0.75 && end - t >= 0.5 && local.some((p) => p.beat === t),
          ),
        ];
        for (const [k, t] of attacks.entries()) {
          const until = attacks[k + 1] ?? end;
          add(notes, 'B', t, until, root, k ? 'dm' : 'Dum', gain * (k ? 0.86 : 1));
        }
        from = end;
        continue;
      }
      const down = local.find((p) => p.beat - from >= 1.5 && end - p.beat >= 1);
      const phraseEnd = end === w.end && (!next || next.start > end + eps);
      if (!down || phraseEnd || w.section.kind === 'outro' || w.section.bass === 'sustain') {
        add(notes, 'B', from, end, root, 'Dum', gain);
      } else {
        const pedal = next?.bassPc === w.bassPc && slots[i - 1]?.bassPc === w.bassPc;
        const turn =
          canMove &&
          !easy &&
          options.find(
            (n) =>
              (Math.abs(n - (bass[i + 1] ?? root)) <= 5 && next?.root !== w.root) ||
              (pedal && (notes.B.slice(-2).every((event) => event.midi === root) || w.section.energy >= 3)),
          );
        const pickup = pulses.find(
          (p) => p.beat - down.beat >= 0.75 && end - p.beat >= 0.5 && !Number.isInteger(p.beat),
        );
        const push =
          !easy && w.section.energy >= 3 && pickup && next && next.root !== w.root && next.start === end;
        add(notes, 'B', from, down.beat - 0.25, root, 'Dum', gain);
        const reply = turn || root;
        const nextAttack = push ? pickup.beat : end - 0.25;
        const release = lead.find(
          (n) => finish(n) > down.beat + eps && n.start < nextAttack && Math.abs(n.midi! - reply) === 13,
        );
        if (!release || release.start - down.beat >= 0.5)
          add(notes, 'B', down.beat, release?.start ?? nextAttack, reply, 'dm', gain * 0.87);
        if (push) add(notes, 'B', pickup.beat, end, root, 'dn', gain * 0.74);
      }
      from = end;
    }
  }
}

// A held vocal and a change of harmony allow a short broken-chord reply.
// All three members are one written group and stay inside the same harmony.
function relay(notes: Notes, rows: ChordStroke[], lead: NoteEvent[], tempo: number) {
  if (tempo > 96) return;
  let last = -Infinity;
  for (const row of rows) {
    if (row.start - last < 8 || row.duration < 2 || row.section.kind === 'outro') continue;
    const held = lead.find((n) => n.start <= row.start + eps && finish(n) >= row.start + 1.75);
    if (!held || !row.cadence) continue;
    const classes = new Set(row.pitches.map(pc));
    const at = Math.ceil(row.start - eps);
    if (at + 2 > row.end + eps || finish(held) < at + 2 - eps) continue;
    const group = (v: 'S' | 'A', t: number, hi: number, lo: number) => {
      const tones = Array.from({ length: hi - lo + 1 }, (_, k) => hi - k).filter(
        (n) => classes.has(pc(n)) && ![1, 13].includes(Math.abs(n - held.midi!)),
      );
      if (tones.length < 3 || tones[0] - tones[2] > 9) return;
      return tones.slice(0, 3).map((midi, i): NoteEvent => ({
        id: 'answer-' + v + '-' + t + '-' + i,
        origin: 'arranged',
        start: t + i / 3,
        duration: 1 / 3,
        midi,
        velocity: 0.49 - i * 0.035,
        lyric: i ? '' : 'Hoo',
        sourceTuplet: {
          group: 'reply-' + v + '-' + t,
          index: i,
          count: 3,
          actual: 3,
          normal: 2,
          type: 'eighth',
          dots: 0,
        },
      }));
    };
    const top = group('S', at, 76, 64),
      middle = group('A', at + 1, 69, 56);
    if (!top || !middle) continue;
    const tenor = notes.T.find((n) => inside(n.start, row.start, row.end));
    if (tenor && tenor.midi! >= middle[2].midi!) continue;
    for (const [v, run] of [
      ['S', top],
      ['A', middle],
    ] as const) {
      notes[v] = notes[v].filter((n) => !inside(n.start, row.start, row.end));
      notes[v].push(...run);
    }
    last = row.start;
  }
}

export function writeComping(
  slots: JazzSlot[],
  pulses: Pulse[],
  lead: NoteEvent[],
  bass: number[],
  easy: boolean,
  transpose: number,
  tempo: number,
  voice: (frames: ChordStroke[]) => number[][],
  groove?: Groove,
) {
  const notes: Notes = { S: [], A: [], T: [], B: [] };
  const rows = strokes(slots, pulses, lead, easy, groove);
  bassLine(notes, slots, pulses, bass, easy, transpose, lead, rows);
  // Solve one voicing over the complete repeated figure. Repeated strokes
  // change the articulation, not the chord or its inversion.
  const frames: ChordStroke[] = [];
  const frameIndex = rows.map((row) => {
    const last = frames.at(-1);
    if (row.group?.lowHits && last && last.group === row.group) {
      last.end = row.end;
      last.duration = last.end - last.start;
    } else frames.push({ ...row });
    return frames.length - 1;
  });
  const voicings = voice(frames);
  const stack = frameIndex.map((i) => voicings[i]);
  for (const [i, row] of rows.entries()) {
    const gain = 0.39 + row.section.energy * 0.058;
    const quiet = row.section.kind === 'outro' || row.section.texture === 'sparse';
    const active = lead.filter((n) => n.start < row.end - eps && finish(n) > row.start + eps);
    for (const [v, key] of (['S', 'A', 'T'] as const).entries()) {
      const pitch = stack[i][v];
      const next = rows[i + 1];
      const held = next && next.start === row.end && !next.opening && stack[i + 1][v] === pitch;
      const clashes = (n: NoteEvent) => [1, 13].includes(Math.abs(n.midi! - pitch));
      const singer = active.find(clashes);
      const bass = notes.B.find(
        (n) => n.start < row.end - eps && finish(n) > row.start + eps && (clashes(n) || n.midi! >= pitch),
      );
      const previous = notes[key].at(-1);
      // Keep one guide tone in the air while the others re-articulate.
      const carry = row.group?.lowHits
        ? false
        : row.group
          ? key === row.group.anchor || row.group.task === 'hold'
          : (key === 'T' && !row.lift) ||
            (key === 'A' && row.lift && row.section.energy < 4) ||
            (key === 'S' && quiet) ||
            (held && previous?.midi === pitch && notes[key].at(-2)?.midi === pitch);
      const sustain = row.group
        ? !!row.group.lowHits || row.group.task === 'hold' || row.cadence || easy || carry
        : quiet || row.cadence || easy || (carry && held);
      const gate = sustain
        ? row.duration
        : Math.min(row.duration, row.duration >= 1 ? row.duration - 0.25 : 0.5);
      const to = Math.min(row.start + gate, singer?.start ?? Infinity, bass?.start ?? Infinity);
      if (to - row.start < 0.5 - eps) continue;
      if (
        (!row.opening ||
          (row.group &&
            previous &&
            rows[i - 1]?.section.id === row.section.id &&
            row.start - previous.start < tempo / 10)) &&
        carry &&
        previous?.midi === pitch &&
        Math.abs(finish(previous) - row.start) < eps
      ) {
        previous.duration = to - previous.start;
        continue;
      }
      const syllable =
        quiet || (sustain && gate >= 1.5) ? 'Ooh' : row.opening ? 'Doo' : gate < 0.75 ? 'dn' : 'da';
      add(
        notes,
        key,
        row.start,
        to,
        pitch,
        syllable,
        gain * (key === 'S' ? 0.86 : 1) * (row.opening ? 1 : 0.88),
      );
    }
  }
  if (!easy && !groove) relay(notes, rows, lead, tempo);
  return notes;
}
