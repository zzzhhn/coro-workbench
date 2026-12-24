import type { Phrase } from './choirGesture';
import type { Lift } from './recordingLift';
import { snap } from './recordingColours';

/** One mouth: articulate the pedal's changes with the upper structure.
 * In the break exchange the fifth and root on the kit's eighths. The
 * source includes very short string attacks; this is a composed fill. */
export function pocketBass(stage: Phrase, lift: Lift) {
  const { start, steps, mode, release, second, tint } = lift;
  const line = stage.phrase(start, 8, 'landing', ['b']);
  if (!line) return false;
  const { fit, put } = line;
  const foot = (t: number, root: number, duration: number, register = 44, strength = 0.65) =>
    put('b', t, fit('b', root, register), duration, t === 0 ? 'Dm' : 'dm', strength);
  const intro = mode === 'opening',
    straight = mode === 'chant' || intro;
  for (const [i, move] of steps.entries()) {
    const next = steps[i + 1];
    const duration = next
      ? next.t - move.t
      : release === 'walk'
        ? 1.5
        : release === 'ring'
          ? 3.5
          : release === 'drop'
            ? straight
              ? 2.25
              : 1.5
            : intro && release !== 'turn'
              ? 3
              : 2.25;
    const gate = next && !straight ? duration * 0.75 : duration;
    if (!foot(move.t, move.root, Math.round(gate * 4) / 4)) return false;
  }
  const landing = steps.at(-1)!.root;
  if (release === 'drop') {
    const bass = second.bass[0].midi!;
    if (!straight) foot(3.5, landing, 0.5);
    const change = 4 + tint!;
    if (!foot(4, bass, tint! - (straight ? 0 : 0.25))) return false;
    if (!foot(change, bass, straight && mode === 'chant' ? 8 - change : intro ? 1 : 1.5, straight ? 43 : 50))
      return false;
    // A run only where the bassist outlines it; otherwise land on the
    // last offbeat instead of trying to sing sub-sixteenth fret noise.
    const run = second.bass.filter((n) => n.start >= start + 6.5);
    if (intro)
      for (const n of run) {
        const t = snap(n) - start;
        if (t >= 6.5 && t < 8) foot(t, n.midi!, 0.5, 50);
      }
    else if (run.length) foot(7.5, run.at(-1)!.midi!, 0.5);
  } else if (release === 'walk') {
    const fifth = landing + 7;
    if (intro) {
      for (const [i, n] of second.bass.filter((n) => n.start >= start + 6).entries()) {
        const t = snap(n) - start;
        if (t < 8) foot(t, n.midi!, 0.5, i === 2 ? 48 : 44);
      }
    } else {
      foot(5, fifth, 0.5, 52);
      foot(5.5, landing, 0.75);
      foot(6.5, fifth, 0.5, 52);
      if (lift.number === 0) {
        foot(7, landing + 2, 0.5, 48, 0.53);
        foot(7.5, fifth, 0.5);
      }
    }
  } else if (release !== 'ring') {
    const up = release === 'rebound';
    if (intro && up) foot(6.5, landing + 7, 1.5);
    else {
      foot(6, landing + 7, 0.5);
      foot(6.5, landing, up || intro ? 0.75 : 1);
      if (up) foot(7.5, landing + 7, 0.5);
    }
  }
  return line.commit(steps.length + (release === 'ring' ? 0 : 1));
}
