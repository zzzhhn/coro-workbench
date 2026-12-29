import { byStart, ends, includesTone, near, pc, type Colour } from './recordingColours';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { planVocalBreaths, phraseLimitSeconds } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

type Pitch = NoteEvent & { midi: number };
type Keys = NonNullable<Colour['piano']>['keys'];

/** On an out-and-back slide, the changing fundamental can create a fret
 * between each sustained pitch. A second instrument must actually play
 * the target on the pulse. Leave both measured anchors intact. */
export function sungBassSteps(bar: Colour) {
  const out: Colour['bass'] = [];
  for (let i = 0; i < bar.bass.length; i++) {
    const [a, b, c, d, e] = bar.bass.slice(i, i + 5);
    const t = b && Math.round(b.start);
    if (
      e &&
      a.midi != null &&
      b.midi != null &&
      c.midi != null &&
      t >= bar.start &&
      t + 2 <= bar.start + 4 &&
      a.duration >= 1 &&
      Math.abs(ends(a) - t) <= 0.125 &&
      e.midi === a.midi &&
      b.midi === d.midi &&
      Math.abs(b.midi - a.midi) === 1 &&
      c.midi - b.midi === b.midi - a.midi &&
      b.duration <= 0.375 &&
      d.duration <= 0.375 &&
      Math.abs(b.start - t) <= 0.125 &&
      Math.abs(d.start - t - 1) <= 0.125 &&
      ends(b) === c.start &&
      ends(d) === e.start &&
      Math.abs(ends(c) - t - 1) <= 0.125 &&
      c.duration >= 0.5 &&
      e.duration >= 0.5 &&
      bar.piano?.keys[2 * (t - bar.start)].some(
        ([m, w, on]) => pc(m) === pc(c.midi!) && w >= 40 && on != null,
      )
    ) {
      out.push(
        { ...a, duration: t - a.start },
        { ...c, start: t, duration: 1 },
        { ...e, start: t + 1, duration: ends(e) - t - 1 },
      );
      i += 4;
    } else out.push(a);
  }
  return out;
}

/** A piano's lowest *new* attack is often above its still ringing pedal.
 * Look for a step in the low register which is struck, not merely the
 * strongest overtone of the old key. Keep the observation and write a
 * singable octave for the bass. */
function steps(keys: Keys, root: number, from: number, to: number) {
  const shifts = new Map<number, number>();
  for (let i = from + 2; i < to; i += 2) {
    const row = keys[i];
    const active = row.filter(
      ([m, h, ms]) =>
        m <= 60 &&
        h >= 45 &&
        ms != null &&
        pc(m - root) !== 0 &&
        keys[i + 1]?.some(
          ([n, w, on]) => (n === m && w >= 14) || (on != null && w >= 50 && h >= 60 && Math.abs(m - n) <= 2),
        ),
    );
    const key = active.sort((a, b) => a[0] - b[0])[0]?.[0];
    if (key == null) continue;
    const distance = Math.abs(near(key, root) - root);
    // Close movement out of the pedal register, or the bottom of a
    // separate chord which resolves by step to the next hole in the line.
    const lower = key <= 52 && distance <= 2 && key - root <= 12 && key - root >= -5;
    const partner = row.filter(([m, w, on]) => m > key && w >= 20 && on != null);
    const next = keys[i + 2]?.some(
      ([n, w, on]) => on != null && w >= 45 && Math.abs(n - key) <= 2 && n !== key,
    );
    const pivot = i % 4 === 0 && key <= 59 && partner.length >= 2 && next;
    if (lower || pivot || (shifts.has(i - 2) && Math.abs(shifts.get(i - 2)! - key) <= 2)) shifts.set(i, key);
  }
  return shifts;
}

export function pianoGround(project: ScoreProject, bass: ScorePart, bars: Map<number, Colour>) {
  const shift = project.arrangement!.options.transpose;
  if (
    !bass.range ||
    bass.symbols?.length ||
    bass.notes.some(
      (n) =>
        !hasPitch(n) ||
        n.origin !== 'arranged' ||
        n.sourceRef ||
        n.vocalTask ||
        n.retainedLeadEvent ||
        n.tieTo ||
        n.slurTo ||
        n.sourceTuplet ||
        n.graceBefore?.length ||
        n.writtenPitch,
    )
  )
    return;
  const [lo, hi] = bass.range;
  const line = bass.notes.filter(hasPitch).map((n) => ({ ...n }));
  let changed = false;
  let inverted = false;
  const put = (n: Pitch, at: number, key: number) => {
    const stop = ends(n);
    if (at - n.start < 0.5 || stop - at < 0.5) return;
    const ceiling = Math.min(
      hi,
      ...project.parts
        .filter((v) => v.role === 'harmony')
        .flatMap((v) =>
          v.notes.filter((n) => hasPitch(n) && n.start < stop && ends(n) > at).map((n) => n.midi! - 2),
        ),
    );
    const closest = near(key + shift, n.midi);
    const pitch = closest >= lo && closest <= ceiling ? closest : near(key + shift, (lo + ceiling) / 2);
    if (pitch < lo || pitch > ceiling || Math.abs(pitch - n.midi) > 12) return;
    const tail = { ...n, id: 'key-b-' + at, start: at, duration: stop - at, midi: pitch, lyric: 'Dm' };
    delete tail.dynamic;
    n.duration = at - n.start;
    changed = true;
    line.push(tail);
    return tail;
  };
  for (const [t, b] of bars) {
    if (!b.piano || !b.chords.length) continue;
    const keys = b.piano.keys;
    const inside = line.filter((n) => n.start < t + 4 && ends(n) > t);
    const fresh = (i: number) => keys[i].filter(([, w, on]) => w >= 24 && on != null);
    const attacks = keys.map((_, i) => fresh(i));
    const [first, second] = b.chords;
    // A chromatic change of third can sit above a short, weaker piano
    // pickup. Carry that descent into the bass octave if the minor third
    // really lands there. A periodic electric bass always owns its pickup.
    if (second && second.start === t + 2 && second.pitches.length >= 3) {
      const third = second.pitches[0] + 4;
      const at = inside.find((n) => n.start === t + 2 && ends(n) <= t + 3);
      const to = inside.find((n) => n.start === t + 3);
      if (
        at &&
        to &&
        to.midi === at.midi + 1 &&
        pc(to.midi - shift) === pc(third - 1) &&
        includesTone(second.pitches, third - 1) &&
        b.bass.some(
          (n) =>
            n.id.startsWith('low-piano-') &&
            n.start === at.start &&
            n.midi != null &&
            pc(n.midi + shift) === pc(at.midi),
        ) &&
        attacks[4].some(
          ([m, w]) =>
            pc(m - third) === 0 &&
            w >= 50 &&
            w > Math.max(0, ...attacks[4].filter(([k]) => pc(k + shift) === pc(at.midi)).map(([, v]) => v)),
        ) &&
        keys[5].some(([m, w]) => pc(m - third) === 0 && w >= 20) &&
        attacks[6].some(([m, w]) => pc(m - third + 1) === 0 && w >= 50) &&
        to.midi + 1 <= hi
      ) {
        at.midi = to.midi + 1;
        changed = true;
      }
    }
    const rootNote = inside.find((n) => n.start === t && ends(n) >= t + 2.5);
    if (rootNote && first.pitches.length && pc(rootNote.midi - shift) === pc(first.pitches[0])) {
      const tone = first.pitches[0];
      const keyHeld = (m: number, i: number) => keys[i].some(([k, w]) => pc(k - m) === 0 && w >= 28);
      // A flat ninth on a long unresolved sus can beat against a sung root.
      // Let the bass take the lower guide tone of the piano voicing. A
      // suspension with an actual major-third resolution stays on its root.
      const quality = (d: number) => includesTone(first.pitches, tone + d);
      const stroke = (m: number, w: number, i: number) =>
        attacks[i].some(([k, v]) => pc(k - m) === 0 && v >= w && k < 60);
      if (
        !second &&
        first.duration >= 4 &&
        quality(5) &&
        quality(10) &&
        !quality(4) &&
        !quality(3) &&
        rootNote.duration >= 3.5 &&
        rootNote.duration <= 4 &&
        rootNote.midi - 2 >= lo &&
        [0, 1, 2].some((i) => stroke(tone + 10, 55, i)) &&
        keys.filter((_, i) => keyHeld(tone + 1, i) && keyHeld(tone + 5, i)).length >= 3 &&
        attacks.flat().some(([k, w]) => pc(k - tone) === 1 && w >= 40)
      ) {
        rootNote.midi -= 2;
        changed = inverted = true;
        continue;
      }
      // Do not turn a scattering of short low detections into six separate
      // syllables. Follow the piano's fifth and return, and only take the
      // final eighth pickup if both instruments actually reach that fifth.
      const pickup = b.bass.find(
        (n) =>
          n.midi != null &&
          n.start >= t + 3.5 &&
          n.start < t + 4 &&
          ends(n) >= t + 3.875 &&
          pc(n.midi - tone) === 7,
      );
      const breatheBefore =
        rootNote.duration === 3.5 &&
        pickup &&
        pickup.start > ends(rootNote) &&
        ends(pickup) === t + 4 &&
        line.some((n) => n.start === t + 4 && n.duration >= 0.5);
      if (
        !second &&
        quality(7) &&
        quality(4) &&
        (rootNote.duration === 4 || breatheBefore) &&
        pickup &&
        b.bass.filter(
          (n) => n.midi != null && n.start >= t + 1.5 && n.duration <= 0.375 && pc(n.midi - tone) === 0,
        ).length >= 2 &&
        stroke(tone + 7, 45, 2) &&
        keys[4].some(([m]) => pc(m - tone) === 7) &&
        stroke(tone, 55, 6) &&
        !line.some((n) => n !== rootNote && n.start < t + 4 && ends(n) > t)
      ) {
        const fifth = put(rootNote, t + 1, tone + 7);
        if (fifth) {
          const answer = put(fifth, t + 3, tone);
          if (answer) {
            // If the last eighth actually sounds into the next downbeat,
            // move its half-beat of air to before the returning gesture.
            if (breatheBefore) {
              fifth.duration -= 0.5;
              answer.duration += 0.5;
            }
            put(answer, t + 3.5, tone + 7);
          }
          continue;
        }
      }
      // When the accompaniment drops away early, articulate the held
      // pedal again at the release or at the answering upper entrance.
      const lift =
        keys.slice(4).every((row) => row.every(([m]) => m >= 55)) &&
        keys[0].some(([m, w, at]) => pc(m - tone) === 0 && w >= 45 && at != null && m <= 55);
      const answer = attacks[3].some(([m]) => m >= 67);
      if (
        lift &&
        includesTone(first.pitches, tone + 3) &&
        (answer || (keyHeld(tone, 3) && (b.bass.length || attacks[2].length >= 2)))
      ) {
        const cue = answer || (attacks[2].length >= 2 && !attacks[4].length) ? 1.5 : 2;
        if (put(rootNote, t + cue, tone)) continue;
      }
      // The upper voices have changed to a dominant resolution. Let the
      // singer mark the release of a suspension even on a held low key.
      if (
        second &&
        second.start === t + 2 &&
        pc(second.pitches[0]) === pc(tone) &&
        includesTone(first.pitches, tone + 5) &&
        includesTone(second.pitches, tone + 4) &&
        attacks[4].some(([m, w]) => pc(m - tone) === 4 && w >= 45)
      ) {
        const tail = inside.find((n) => n !== rootNote && n.start > t + 2 && n.midi === rootNote.midi);
        if (tail && tail.start === ends(rootNote)) {
          tail.duration += tail.start - t - 2;
          tail.start = t + 2;
          rootNote.duration = 2;
          changed = true;
        } else put(rootNote, t + 2, tone);
        continue;
      }
      // A spread minor seventh: the fifth arrives above a third still
      // ringing from the low attack. Move into that inversion by a third,
      // not by another octave to the top of the arpeggio.
      if (
        !second &&
        b.bass.some((n) => n.id.startsWith('low-piano-')) &&
        includesTone(first.pitches, tone + 10) &&
        includesTone(first.pitches, tone + 3) &&
        attacks[2].some(([m, w]) => m >= 60 && w >= 45 && pc(m - tone) === 7) &&
        [0, 1, 2, 3, 4].every((i) => keyHeld(tone + 3, i))
      ) {
        if (put(rootNote, t + 1, tone + 3)) continue;
      }
    }
    const left = b.bass.filter((n) => n.id.startsWith('low-piano-') && n.midi != null && n.duration >= 0.5);
    for (const n of inside) {
      if (!left.length || n.start < t || n.start % 1 || ends(n) > t + 4 || n.duration < 1.5) continue;
      const key = left.find((k) => Math.abs(k.start - n.start) <= 0.15 && pc(k.midi! + shift) === pc(n.midi));
      if (!key) continue;
      let here = n;
      for (const [i, m] of steps(keys, key.midi!, 2 * (n.start - t), Math.floor(2 * (ends(n) - t)))) {
        here = put(here, t + i / 2, m) ?? here;
      }
      // A struck third doubled in two octaves can lead the singer out of
      // an inversion, even after the lowest physical key has died away.
      if (
        n.start === t + 2 &&
        second &&
        second.pitches.length &&
        pc(second.pitches[0]) === pc(key.midi!) &&
        includesTone(second.pitches, key.midi! + 4) &&
        attacks[6].filter(([m, w]) => pc(m - key.midi!) === 4 && w >= 45 && m >= 55).length >= 2 &&
        keys[7].some(([m, w]) => pc(m - key.midi!) === 4 && w >= 25)
      )
        put(n, t + 3, key.midi! + 4);
    }
    // Rearticulate a held electric pedal on an independent left-hand
    // stroke. Give precedence to an actual new bass attack or a breath.
    const pedal = b.bass.find((n) => n.start <= t + 0.25 && n.duration >= 2.75 && ends(n) >= t + 2.75);
    if (!pedal || pedal.midi == null || pedal.id.startsWith('low-')) continue;
    const root = pedal.midi;
    let hold = inside.find(
      (n) => n.start <= t + 0.25 && ends(n) >= t + 2.5 && pc(n.midi - shift) === pc(root),
    );
    if (!hold) continue;
    if (hold.start < t && fresh(0).some(([m, w]) => pc(m - root) === 0 && w >= 45))
      hold = put(hold, t, root) ?? hold;
    if (hold.start < t || attacks.flat().length < 7) continue;
    const late = attacks[6];
    const triad = (n: number) => includesTone(first.pitches, root + n);
    // On a long dominant pedal a newly struck third over the resolving
    // accompaniment is a singable change of inversion.
    if (
      triad(4) &&
      triad(10) &&
      attacks[4].some(([m, w]) => m < 60 && w >= 55 && pc(m - root) === 4) &&
      keys.slice(0, 4).every((row) => row.some(([m]) => pc(m - root) === 10)) &&
      keys[5].some(([m, w]) => pc(m - root) === 4 && w >= 30)
    ) {
      if (attacks[3].length >= 2) hold = put(hold, t + 1.5, root) ?? hold;
      put(hold, t + 2, root + 4);
      continue;
    }
    const heldSeventh = attacks[3].filter(([m, w]) => pc(m - root) === 10 && w >= 35);
    if (
      triad(3) &&
      triad(10) &&
      heldSeventh.length >= 2 &&
      keys[4].some(([m, w]) => pc(m - root) === 10 && w >= 40)
    ) {
      if (put(hold, t + 2, root + 10)) continue;
    }
    if (
      second &&
      second.start === t + 2 &&
      includesTone(second.pitches, root + 3) &&
      attacks[4].some(([m, w]) => m < 56 && pc(m - root) === 0 && w >= 50) &&
      late.some(([m]) => m < 60 && pc(m - root) === 11) &&
      keys[7].some(([m, w]) => pc(m - root) === 11 && w >= 40)
    ) {
      if (put(hold, t + 3, root - 1)) continue;
    }
    if (
      !second &&
      triad(4) &&
      keys[4].some(([m, , ms]) => ms != null && pc(m - root) === 0 && m < 55) &&
      keys[4].filter(([m, w]) => pc(m - root) === 0 && w >= 18).length >= 2 &&
      keys[5].some(([m]) => pc(m - root) === 0)
    ) {
      if (put(hold, t + 2, root)) continue;
    }
    const accent =
      attacks[3].some(([m, w]) => m < 54 && w >= 30) && keys[0].some(([m]) => pc(m - root) === 0 && m < 50);
    if (accent && attacks[2].length >= 3) put(hold, t + 1.5, root);
    else if (
      !second &&
      late.some(([m]) => m < 54) &&
      late.length >= 3 &&
      (attacks[4].length < 2 || late.some(([m, w]) => w >= 90 && m < 60))
    )
      put(hold, t + 3, root);
  }
  if (!changed) return;
  let serial = 0;
  bass.notes = planVocalBreaths(
    line.sort(byStart),
    project.tempo,
    4,
    phraseLimitSeconds(project.arrangement!.options.difficulty),
    () => 'piano-air-' + ++serial,
    0.3,
    { preferReattack: true },
  ).notes;
  project.arrangement!.report.changes.push('钢琴踏音上另有低声部移动，贝斯按换键分句。');
  if (inverted)
    project.arrangement!.report.changes.push('挂留和弦的降九音持续时，合唱低音改唱钢琴的七音转位。');
}
