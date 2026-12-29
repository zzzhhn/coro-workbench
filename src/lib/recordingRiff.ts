import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { currentColours, ends, includesTone, near, pc, type Colour } from './recordingColours';
import { singChords, type SectionChord } from './sectionChords';

type Pitch = NoteEvent & { midi: number };
type Figure = {
  bar: Colour;
  first: number;
  target?: number;
  turn: number;
  pickup?: number;
  upper?: number;
  approach?: number;
};

// Distinguish a rolled string from a move to a new bass. Allow an
// anticipated downbeat; its attack may live in the previous bar.
function readBar(bar: Colour): Figure | undefined {
  if (!bar.chords.length || bar.chords.some((c) => c.pitches.length < 3)) return;
  const t = bar.start;
  const attacks = bar.bass.filter((n) => n.midi != null && n.start >= t - 0.2 && n.start < t + 3.8);
  const head = attacks.find((n) => n.start <= t + 0.2 && n.duration >= 0.75);
  if (!head || !bar.chords.some((c) => c.start <= t && ends(c) > t && includesTone(c.pitches, head.midi!)))
    return;
  const first = pc(head.midi!);
  const next = attacks.find(
    (n) =>
      n.start >= t + 1.25 &&
      n.start <= t + 2.25 &&
      n.duration >= 0.875 &&
      pc(n.midi!) !== first &&
      Math.abs(n.start - Math.round(2 * n.start) / 2) <= 0.125,
  );
  if (next) {
    const target = pc(next.midi!);
    if (!bar.chords.some((c) => c.start <= t + 2 && ends(c) > t + 2 && includesTone(c.pitches, target)))
      return;
    return { bar, first, target, turn: Math.round((next.start - t) * 2) / 2 };
  }
  const tail = attacks.at(-1),
    pickup = attacks.at(-2);
  if (
    !tail ||
    !pickup ||
    tail.start < t + 3.25 ||
    pc(tail.midi!) !== first ||
    pickup.start < t + 2.75 ||
    pickup.duration < 0.25 ||
    pc(pickup.midi!) === first ||
    !includesTone(bar.chords[0].pitches, pickup.midi!)
  )
    return;
  // A bend into the repeated pedal is sometimes tracked as a short
  // neighbouring pitch. Only accept one that returns to the same string.
  if (
    attacks.some(
      (n, j) =>
        n.start < pickup.start &&
        pc(n.midi!) !== first &&
        n.duration > 0.375 &&
        !(
          n.duration < 0.75 &&
          Math.abs(n.midi! - attacks[j + 1].midi!) === 1 &&
          pc(attacks[j + 1].midi!) === first &&
          ends(n) === attacks[j + 1].start
        ),
    )
  )
    return;
  if (attacks.filter((n) => pc(n.midi!) === first).length < 3) return;
  return { bar, first, pickup: pc(pickup.midi!), turn: 2 };
}

// Several clearly voiced turns establish which upper root can carry a
// pedal *and* lead into the next chord. One uncertain chord label should
// neither break that motion nor send a singer to a different inversion.
function carryPedal(figures: Map<number, Figure>, kicks: Set<number>) {
  const observations = [...figures.values()].flatMap((f) => {
    const g = figures.get(f.bar.start + 4);
    const [head, change] = f.bar.chords;
    if (
      f.pickup == null ||
      g?.target == null ||
      !change ||
      f.bar.chords.length !== 2 ||
      ends(head) !== f.bar.start + f.turn ||
      change.start !== ends(head) ||
      !kicks.has(change.start)
    )
      return [];
    const tone = pc(change.pitches[0]);
    const heard = (frames: number[][], n: number) => frames.filter((row) => includesTone(row, n)).length >= 2;
    if (!heard(f.bar.pitches.slice(4), tone) || !heard(g.bar.pitches.slice(0, 4), tone)) return [];
    return [{ f, g, tone }];
  });
  for (const { f, g } of observations) {
    const votes = observations.filter(
      (r) =>
        r.f.first === f.first &&
        r.f.pickup === f.pickup &&
        r.g.first === g.first &&
        r.g.target === g.target &&
        r.g.turn === g.turn &&
        includesTone(r.f.bar.chords[1].pitches, r.f.first) &&
        includesTone(r.g.bar.chords[0].pitches, r.tone),
    );
    const tone = votes.find(
      (r) => votes.filter((v) => v.tone === r.tone).length >= Math.max(3, 0.75 * votes.length),
    )?.tone;
    if (
      tone == null ||
      tone === f.first ||
      ![f.bar.pitches.slice(4), g.bar.pitches.slice(0, 4)].every(
        (segments) =>
          segments.some((row) => includesTone(row, tone)) &&
          segments.some((row) => includesTone(row, tone + 4)),
      )
    )
      continue;
    f.upper = tone;
    g.approach = tone;
  }
}

// Share the articulation of recurring figures, without assuming a cycle length.
// All pitches and attacks must still be supported in the local bar.
export function riffFigures(p: ScoreProject, bass: ScorePart) {
  const result = new Map<number, Figure>();
  if (p.tempo > 150 || bass.muted || !bass.volume || bass.sourceId !== 'bass') return result;
  const bars = currentColours(p, bass);
  const figures = [...bars.values()].map(readBar).filter((r): r is Figure => !!r);
  const drums = p.parts
    .filter((v) => v.role === 'percussion' && v.roleSource !== 'manual' && !v.muted && v.volume > 0)
    .flatMap((v) => v.notes.filter((n) => n.origin === 'transcribed' && n.velocity > 0));
  if (!drums.length || p.source.analysis?.quality?.drumHitVersion !== 'stem-kit-hits-1') return result;
  for (const f of figures) {
    const t = f.bar.start;
    const hits = drums.filter((n) => n.start >= t && n.start < t + 4);
    if (
      !hits.some((n) => n.midi === 38 && n.start % 2 === 1) ||
      hits.some((n) => n.sourceTuplet || (n.midi === 36 && !Number.isInteger(n.start * 4)))
    )
      continue;
    const group = figures.filter(
      (r) => f.first === r.first && f.target === r.target && f.turn === r.turn && f.pickup === r.pickup,
    );
    if (group.length < 3 || !group.some((r) => r !== f && Math.abs(r.bar.start - t) <= 32)) continue;
    if (
      f.target != null &&
      group.filter((r) => drums.some((n) => n.midi === 36 && n.start === r.bar.start + r.turn)).length < 2
    )
      continue;
    result.set(t, f);
  }
  if (![...result.values()].some((r) => r.pickup != null)) result.clear();
  carryPedal(result, new Set(drums.filter((n) => n.midi === 36 && n.velocity >= 0.5).map((n) => n.start)));
  return result;
}

// A shared riff fixes the harmony, not the singer's consonants. Distil
// the local plucks on either side of the turn. Ignore short slides,
// out-of-chord detector flicks and little runs under a single accent.
type Pluck = Colour['bass'][number] & { midi: number };
const eighth = (x: number) => Math.round(x * 2) / 2;
export function riffArticulation(
  bar: Colour,
  turn: number,
  target: number | undefined,
  anchors: Pitch[],
  shift: number,
  range: readonly [number, number],
  melody: readonly Pitch[],
) {
  const t = bar.start;
  const attacks = bar.bass.filter(
    (n): n is Pluck => n.midi != null && n.start >= t - 0.2 && n.start < t + 3.8,
  );
  const head = attacks.find((n) => n.start <= t + 0.2 && n.duration >= 0.75);
  if (!head || !bar.chords.length || anchors.length < 2 || anchors[0].start !== t) return anchors;
  const peak = Math.max(...attacks.map((n) => n.velocity));
  const strong = (p: Pluck) => p.velocity >= Math.max(0.45, peak * 0.8) && p.duration >= 0.375;
  // Cap the additional work at one response per end of the figure.
  // Never use one of these pickups as a new harmonic boundary.
  const line = anchors.map((n) => ({ ...n }));
  const room = (p: Pluck, at: number, span: number) => {
    const midi = near(pc(p.midi + shift), (range[0] + range[1]) / 2);
    if (midi < range[0] || midi > range[1]) return;
    const start = t + at;
    const syllables = melody.filter((n) => n.start >= start - 0.5 && n.start < start + 0.5);
    // A pickup under a quick succession of lead attacks obscures the text.
    // Leave it to the rhythm section only when the line actually has room.
    if (syllables.length >= 2 || syllables.some((n) => n.duration < 0.5 && Math.abs(n.start - start) < 0.2))
      return;
    const prev = line.filter((n) => n.start < start).at(-1);
    const next = line.find((n) => n.start >= start);
    const stop = Math.min(t + 4, next?.start ?? Infinity, start + span);
    if (!prev || start - prev.start < 0.5 || stop - start < 0.5) return;
    if (ends(prev) > start) prev.duration = start - prev.start;
    line.push({
      id: 'riff-b-' + start,
      origin: 'arranged',
      start,
      duration: stop - start,
      midi,
      velocity: Math.min(0.71, p.velocity * 0.86),
    });
    line.sort((a, b) => a.start - b.start);
  };
  const first = line[0];
  // Keep a small release before the new pulse when the recording
  // actually leaves air there. Do not turn every tiny gate into a rest.
  const early = attacks.find(
    (n) =>
      n.start >= t + 0.875 &&
      n.start <= t + turn - 0.375 &&
      strong(n) &&
      (pc(n.midi - head.midi) === 7 || (n.midi - head.midi === 12 && turn >= 2)) &&
      includesTone(bar.chords[0].pitches, n.midi),
  );
  const gate = eighth(head.duration);
  if (gate >= 1 && gate <= first.duration - 0.5) first.duration = gate;
  if (early && Math.abs(early.start - t - eighth(early.start - t)) <= 0.13)
    room(early, eighth(early.start - t), 0.5);
  if (target != null) {
    const harmony = bar.chords.at(-1)!;
    const late = attacks.find(
      (n) =>
        n.start >= t + turn + 0.875 &&
        n.start >= t + 2.875 &&
        n.start <= t + 3.625 &&
        strong(n) &&
        pc(n.midi) !== target &&
        includesTone(harmony.pitches, n.midi),
    );
    if (late) {
      const at = late.duration >= 0.625 ? Math.round(4 * (late.start - t)) / 4 : eighth(late.start - t);
      // Preserve a clearly delayed pickup rather than quantizing away a sixteenth.
      const duration = at % 0.5 ? Math.round(late.duration * 4) / 4 : eighth(late.duration);
      if (at <= 3.5) room(late, at, Math.min(1, Math.max(0.5, duration)));
    }
  }
  return line;
}

// After pedal allocation but before choosing the singer's register. Anchor
// arrivals to the shared pulse; a snare can finish an ornamental run.
export function singRiff(
  p: ScoreProject,
  bass: ScorePart,
  line: Pitch[],
  shift: number,
  [lo, hi]: readonly [number, number],
  melody: readonly Pitch[],
) {
  const figures = riffFigures(p, bass);
  let count = 0;
  for (const [t, f] of figures) {
    const a = line.findIndex((n) => n.start >= t - 0.2);
    const b = line.findIndex((n) => n.start >= t + 3.8);
    if (
      a < 0 ||
      b <= a ||
      line[a].start > t + 0.2 ||
      line.slice(a, b).some((n) => n.tieTo || n.slurTo || n.sourceTuplet)
    )
      continue;
    const row: Pitch[] = [];
    const sing = (time: number, tone: number, duration: number, velocity: number) => {
      row.push({
        id: 'riff-b-' + (t + time),
        origin: 'arranged',
        start: t + time,
        duration,
        midi: near(pc(tone + shift), (lo + hi) / 2),
        velocity,
      });
    };
    const root = f.first;
    if (f.target != null) {
      sing(0, root, f.turn, 0.75);
      const hold = f.bar.bass.find(
        (n) => Math.abs(n.start - t - f.turn) <= 0.125 && n.midi != null && pc(n.midi) === f.target,
      );
      if (!hold) continue;
      const gate = Math.max(1, Math.min(3.5 - f.turn, Math.round(hold.duration * 2) / 2));
      sing(f.turn, f.target, gate, 0.7);
    } else {
      const step = line.slice(a, b).find((n) => n.start === t + 2 && n.id.startsWith('groove-b-pedal-'));
      if (f.upper != null || step) {
        sing(0, root, 2, 0.75);
        sing(2, f.upper ?? step!.midi - shift, 1.5, 0.68);
      } else if (f.bar.chords.length === 1 && f.pickup != null) {
        sing(0, root, 2, 0.75);
        sing(3, f.pickup, 0.5, 0.58);
      } else continue;
      sing(3.5, root, 0.5, 0.62);
    }
    if (row.some((n) => n.midi < lo || n.midi > hi)) continue;
    if (a && ends(line[a - 1]) > t) line[a - 1].duration = t - line[a - 1].start;
    const phrase = riffArticulation(f.bar, f.turn, f.target, row, shift, [lo, hi], melody);
    // Keep the common pedal across a sustained change. A break into
    // a picked fifth calls for the new root below it instead.
    if (f.approach != null && phrase[1].start >= t + f.turn) {
      const pedal = near(pc(f.approach + shift), (lo + hi) / 2);
      if (pedal >= lo && pedal <= hi) phrase[0].midi = pedal;
    }
    line.splice(a, b - a, ...phrase);
    count++;
  }
  return count;
}

type Sound = { start: number; duration: number; midi: number };

// A ninth leaning on a minor third wants room. A quick passing note
// should not thin a whole chord. Check both sides of the pedal separately.
export function pedalVoicing(
  root: number,
  chord: number[],
  frames: number[][],
  melody: Sound[],
  start: number,
) {
  const simple = chord.filter((m) => pc(m - root) < 10);
  const voices = new Set(melody.map((n) => pc(n.midi)));
  if (voices.size === 1 && (voices.has(pc(root)) || (melody.length === 1 && melody[0].duration <= 0.5)))
    return [simple, simple];
  const ninth = melody.filter((n) => pc(n.midi - root) === 2).sort((a, b) => a.start - b.start);
  const sustained =
    ninth.length >= 2 &&
    ninth.slice(1).every((n, i) => n.start === ends(ninth[i])) &&
    ends(ninth.at(-1)!) - ninth[0].start >= 1 &&
    frames.filter((r) => includesTone(r, root + 2)).length >= 3;
  if (sustained && includesTone(chord, root + 3)) {
    const suspension = [root, root + 7, root + 2];
    const fourth = voices.has(pc(root + 5)) && frames.slice(4).some((r) => includesTone(r, root + 5));
    return [simple.concat(root + 2), fourth ? suspension.concat(root + 5) : suspension];
  }
  return [0, 2].map((i) => {
    const t = start + i;
    const sings = melody.filter((n) => Math.min(t + 2, ends(n)) - Math.max(t, n.start) >= 1);
    const colour = frames.slice(i * 2, i * 2 + 4);
    if (
      includesTone(chord, root + 3) &&
      sings.some((n) => pc(n.midi - root) === 2) &&
      colour.some((row) => includesTone(row, root + 2))
    )
      return [root, root + 7, root + 2];
    return chord;
  });
}

export function riffChords(source: ScoreProject, p: ScoreProject) {
  const opts = p.arrangement!.options;
  if (opts.recordingFeel !== 'pedal' || opts.engine !== 'groove' || opts.vocalSplit) return;
  const low = p.parts.find((v) => v.id === 'voice-b')?.notes.filter((n) => n.id.startsWith('riff-b-'));
  const original = source.parts.find((v) => v.id === opts.bassPartId);
  if (!low?.length || !original) return;
  const melody = p.parts
    .filter((v) => v.role === 'lead')
    .flatMap((v) => v.notes.filter((n) => n.midi != null && !n.vocalDelivery));
  const kit = p.parts.find((v) => v.role === 'percussion');
  const slots: SectionChord[] = [];
  for (const [start, f] of riffFigures(source, original)) {
    const notes = low.filter((n) => n.start >= start && n.start < start + 4);
    if (!notes.length) continue;
    const [a, b] = f.bar.chords;
    const shift = opts.transpose;
    const active = melody
      .filter((n) => n.start < start + 4 && ends(n) > start)
      .map((n) => ({ ...n, midi: n.midi! - shift }));
    const slot = (i: number, j: number, tones: number[]) =>
      slots.push({
        start: start + i,
        end: start + j,
        band: f.bar.pitches.slice(i * 2, j * 2).map((cell) => cell.map((m) => pc(m + shift))),
        tones: [...new Set(tones.map((m) => pc(m + shift)))],
      });
    // A clearly recorded fundamental supports the previous upper chord
    // as an inversion. A common third can remain in the choir or become a bass pedal.
    const first = f.approach ?? pc(notes[0].midi! - shift);
    const triad = (root: number, pitches: number[]) =>
      pitches.filter((m) => [0, 3, 4, 7, 10, 11].includes(pc(m - root)));
    const supports = (m: number, i: number, j: number) =>
      f.bar.pitches.slice(i, j).filter((row) => includesTone(row, m)).length >= 2;
    if (f.target != null) {
      const root = f.target;
      const next = b ?? a;
      const front = triad(f.first, a.pitches);
      let back = triad(root, next.pitches);
      if (pc(next.pitches[0]) !== root || !b) {
        if (!supports(root + 3, 3, 8) || !supports(root + 7, 3, 8)) continue;
        back = [root, root + 3, root + 7];
      }
      // A third carried from the previous harmony can be the bass of
      // a relative-major triad. Keep the upper common tones on the push.
      if (pc(first - f.first) === 3 && supports(first + 7, 0, 4) && supports(first + 4, 0, 4)) {
        const pickup = active.some(
          (n) => n.start < start + f.turn && ends(n) > start + f.turn && pc(n.midi - root) === 7,
        );
        const sixth = pickup && supports(root + 7, 0, 4);
        slot(0, f.turn, [first, first + 4, first + 7, ...(sixth ? [root + 7] : [])]);
        // On a low solo entrance leave out the fifth; the seventh lets the
        // lower choir hold a common tone without tracking the singer.
        const pedal = includesTone(next.pitches, first) || supports(first, 3, 8);
        if (pedal && !includesTone(back, first)) back.push(first);
        const held = active.some(
          (n) => n.start <= start + f.turn && ends(n) > start + 2 && pc(n.midi - root) === 7,
        );
        const syllables = active.filter((n) => n.start >= start && n.start < start + f.turn);
        const open =
          held ||
          (!active.length && !includesTone(a.pitches, f.first + 10) && !!b) ||
          (syllables.length >= 4 && syllables.every((n) => pc(n.midi) === first));
        if (!open && pedal) back = back.filter((m) => pc(m - root) !== 7);
        if ((!active.length || !pedal) && includesTone(next.pitches, root + 2) && supports(root + 2, 3, 8))
          back.push(root + 2);
      } else {
        if (front.length < 3 || !includesTone(front, first)) continue;
        // A stop in the drums under an anticipated bass is a useful
        // place to suspend the previous fifth rather than fill the rest.
        const stop =
          kit?.notes.some((n) => n.start === start + f.turn && n.midi === 36) &&
          !kit.notes.some((n) => n.start > start + f.turn && n.start < start + 4);
        const call =
          stop && active.some((n) => n.start === start + f.turn && pc(n.midi) === root && n.duration >= 1);
        const resolution = call && active.find((n) => n.start >= start + f.turn + 1 && pc(n.midi) !== root);
        const answer = resolution && supports(resolution.midi, 0, 8) && includesTone(back, root + 3);
        slot(
          0,
          f.turn,
          answer && resolution && pc(resolution.midi - root) === 5
            ? front.filter((m) => pc(m - root) !== 2)
            : front,
        );
        if (answer && resolution) back = [...back, resolution.midi];
        else if (
          stop &&
          includesTone(front, root + 2) &&
          supports(root + 2, 0, 8) &&
          supports(root + 7, 3, 8)
        )
          back = [root, root + 2, root + 7];
        else if (
          !supports(root + 10, 4, 8) ||
          !active.some((n) => n.start < start + f.turn && ends(n) > start + 2)
        )
          back = back.filter((m) => pc(m - root) !== 10);
      }
      slot(f.turn, 4, back);
    } else if (f.pickup != null && !b) {
      const tones = triad(first, a.pitches);
      const [front, back] = pedalVoicing(first, tones, f.bar.pitches, active, start);
      if (front === back) slot(0, 4, front);
      else {
        slot(0, 2, front);
        slot(2, 4, back);
      }
    } else if (b && f.pickup != null) {
      const arrival = notes.find((n) => n.start === start + f.turn);
      if (!arrival) continue;
      const next = pc(arrival.midi! - shift);
      const tones = triad(first, a.pitches);
      if (tones.length === 3 && supports(first + 11, 0, 4)) tones.push(first + 11);
      slot(0, f.turn, tones);
      const resolves = active.some(
        (n) => n.start >= start + f.turn && n.duration >= 0.5 && pc(n.midi - next) === 7,
      );
      if (includesTone(a.pitches, next + 2) && includesTone(a.pitches, next + 5))
        slot(f.turn, 4, [
          next,
          next + 2,
          next + 5,
          ...(!includesTone(b.pitches, next + 2) && resolves && supports(next + 7, 4, 8) ? [next + 7] : []),
        ]);
      else slot(f.turn, 4, b.pitches);
    }
  }
  // A sustained ninth on the record is easy to lose when reducing the
  // keyboard part to triads. Prefer it over a doubled root only when the
  // bass supplies that root and the third and seventh are still available.
  for (const slot of slots) {
    const chord = p.chords.find((c) => c.start <= slot.start && ends(c) >= slot.end);
    if (!chord || !slot.band?.length || slot.end - slot.start < 1) continue;
    const root = pc(chord.pitches[0]),
      ninth = pc(root + 2);
    const has = (interval: number) => slot.tones.includes(pc(root + interval));
    if (
      !has(0) ||
      !(has(3) || has(4)) ||
      !(has(10) || has(11)) ||
      has(2) ||
      !includesTone(chord.pitches, ninth) ||
      !low.some((n) => n.start <= slot.start && ends(n) > slot.start && pc(n.midi!) === root) ||
      slot.band.filter((row) => row.includes(ninth)).length < Math.max(2, slot.band.length * 0.75) ||
      melody.some(
        (n) => n.start < slot.end && ends(n) > slot.start && [0, 1, 11].includes(pc(n.midi! - ninth)),
      )
    )
      continue;
    slot.tones = [ninth, ...slot.tones.filter((t) => t !== root), root];
  }
  const count = singChords(p, slots, undefined, source);
  if (count)
    p.arrangement!.report.changes.push('内声部跟随低音的提前换和弦，共同音连唱；保留独立的录音答句。');
}
