import type { ScorePart, ScoreProject } from './types';
import { touching, type Desk, type Phrase, type Sketch } from './choirGesture';
import { includesTone, pc, supports, type Colour } from './recordingColours';
import { parseChord } from './chordSymbols';
import { hasPitch } from './vocalDelivery';

const inBar = (v: ScorePart, start: number) => v.notes.filter((n) => n.start >= start && n.start < start + 4);
const pair = (line: Sketch, which: 's' | 'a', t: number, m: number, dt: number, word = 'du') => {
  for (const d of [which, (which + '2') as Desk])
    line.put(d, t, line.fit(d, m, which === 's' ? 66 : 61), dt, word, d === which ? 0.49 : 0.32);
};

// The band has stopped. Repeat only the clear partner accents under fast
// syllables. Otherwise answer *in harmony* or let the singer finish alone.
function echo(stage: Phrase, lead: ScorePart, backing: ScorePart, a: number, next: Colour) {
  const tune = inBar(lead, a),
    guide = inBar(backing, a).filter(hasPitch);
  if (!guide.length || tune.length < 6 || tune.some((n) => n.vocalDelivery === 'spoken')) return false;
  const line = stage.phrase(a, 4, 'echo', []);
  if (!line) return false;
  const { put, fit } = line;
  const pulse = guide.filter(
    (n) =>
      n.start % 1 === 0 && n.duration >= 0.5 && tune.some((m) => m.start === n.start && n.midi === m.midi),
  );
  if (pulse.length >= 3 && pulse.length === guide.length) {
    for (const n of pulse) pair(line, 'a', n.start - a, n.midi, Math.min(0.75, n.duration), 'Mm');
  } else if (
    guide.length <= 3 &&
    guide[0].start === a &&
    guide.at(-1)!.start >= a + 3.5 &&
    guide.at(-1)!.midi > guide[0].midi &&
    tune.length >= 10
  ) {
    const root = next.bass[0].midi!;
    const crown = guide[0].midi;
    const strong = tune.filter(hasPitch).filter((n) => n.start > a && Number.isInteger(n.start));
    if (strong.length < 3 || !includesTone(next.pitches[0], root + 7)) return false;
    const high = root + 7;
    for (const n of strong) pair(line, 's', n.start - a, n.midi === crown ? high : high - 2, 0.5);
    if (tune.some((n) => n.start === a + 3.5)) pair(line, 's', 3.5, high - 2, 0.5, 'da');
  } else if (guide.length <= 2 && guide.every((n) => n.start >= a + 3 && n.midi === guide[0].midi)) {
    const t = guide.at(-1)!.start - a;
    for (const d of ['a', 'a2'] as const) put(d, t, fit(d, guide[0].midi, 62), 4 - t, 'ha', 0.4, true);
  } else {
    // A backing response on successive weak syllables with its own
    // stable top note. Do not pick the lead's own octave as a reply.
    const edges = guide.filter(
      (n) =>
        n.start % 1 === 0.25 &&
        n.start > a + 1 &&
        n.duration <= 0.5 &&
        tune.some((m) => m.start === n.start && m.midi && n.midi > m.midi + 1),
    );
    if (edges.length < 2 || edges.length > 3 || edges[1].start - edges[0].start !== 1) return false;
    const peak = Math.max(...edges.map((n) => n.midi));
    for (const [i, n] of edges.entries()) pair(line, 's', n.start - a, peak, i === 0 ? 0.5 : 0.75, 'ya');
  }
  return line.commit(2);
}

// When the band drops away underneath a repeated syncopated call, answer
// with the same contour a third below it. Retain the repeated pivot; carry
// it on a quiet hum as the upper voices lead into the next bass attack.
function turn(stage: Phrase, lead: ScorePart, guide: ScorePart, start: number, root: number, key: number[]) {
  const call = inBar(lead, start - 4).filter(hasPitch),
    line = inBar(lead, start).filter(hasPitch);
  const other = inBar(guide, start).filter(hasPitch);
  const echoes = line.filter(
    (n) =>
      call.some((m) => m.midi === n.midi && m.start === n.start - 4) &&
      other.some((m) => m.midi === n.midi && m.start === n.start),
  );
  if (echoes.length < 5) return false;
  const [x, y, z] = echoes;
  if (
    x.midi !== z.midi ||
    x.midi - y.midi < 4 ||
    x.midi - y.midi > 8 ||
    y.start - x.start !== 0.5 ||
    z.start - y.start !== 0.5
  )
    return false;
  const harmony = stage.phrase(start, 4, 'reply');
  if (!harmony) return false;
  const { put, fit } = harmony;
  const pivot = y.midi;
  const third =
    line.some((n) => n.midi === pivot + 3) || (includesTone(key, pivot) && includesTone(key, pivot + 3))
      ? 3
      : 4;
  for (const n of [x, y, z]) {
    const target = n === y ? pivot : pivot + third;
    put('a2', n.start - start, fit('a2', target, 60), 0.5, 'du');
    if (n === z || call[0].start % 4 === x.start % 4)
      put('a', n.start - start, fit('a', target, 62), 0.5, 'du');
  }
  const landing = line.find((n) => n.start >= z.start + 0.5 && n.midi === pivot);
  const release = line.at(-1)!;
  const sweep = line.find((n) => n.start >= start + 2.5 && n.midi === x.midi - 2);
  if (landing && sweep && release.start - sweep.start >= 0.5 && release.start >= start + 3) {
    put('t', landing.start - start, fit('t', pivot, 57), release.start - landing.start, 'Mm');
    pair(harmony, 's', sweep.start - start, root + 7, release.start - sweep.start, 'ah');
    pair(harmony, 's', release.start - start, x.midi, 4 + start - release.start, 'oo');
  }
  return harmony.commit(4);
}

// A detached figure sometimes *opens out* on the final pickup. The
// previous recogniser quite correctly refuses to label this a whole bar
// of short chords. Write the suspended ninth above the first two stabs
// and resolve it against the sustained bass, using the measured third.
function resolvePedal(stage: Phrase, bar: Colour, next: Colour) {
  const last = bar.bass.at(-1)!,
    root = last.midi!;
  if (
    bar.bass.length < 3 ||
    last.duration < 2 ||
    !next.chords.some((c) => pc(c.pitches[0] - root) === 0) ||
    last.start % 1 !== 0.5 ||
    bar.bass[0].start !== bar.start ||
    !bar.bass.every((n) => n.midi === root && (n === last || n.duration <= 0.75)) ||
    supports(bar.pitches[0], root, [2, 4, 7, 11]) < 4 ||
    supports(next.pitches[0], root, [0, 4, 7]) < 3
  )
    return false;
  const line = stage.phrase(bar.start, 4, 'resolve');
  if (!line) return false;
  for (const [i, n] of bar.bass.entries()) {
    const t = n.start - bar.start;
    pair(line, 's', t, root + (n === last ? 7 : 2), 0.5);
    pair(line, 'a', t, root + (i ? 0 : 11), 0.5);
    line.put('t', t, line.fit('t', root + (i ? 7 : 4), 55), 0.5, 'dn');
  }
  return line.commit(bar.bass.length * 3);
}

// The harmony hangs over the barline while the solo starts a new run.
// Borrow the next chord's colour as a lead-in. A ringing flat sixth in
// the band can be passed to a fifth as the next bass note approaches.
function pedalPickup(stage: Phrase, bar: Colour, after: Colour, lead: ScorePart) {
  const pedal = bar.bass[0],
    root = pedal.midi!,
    start = bar.start;
  const tune = inBar(lead, start).filter(hasPitch),
    end = tune.at(-1);
  if (
    bar.bass.length !== 1 ||
    pedal.start >= start ||
    pedal.duration < 3.5 ||
    !end ||
    end.duration < 0.75 ||
    end.start !== start + 3 ||
    tune.filter((n) => n.duration === 0.25).length < 4 ||
    !includesTone(bar.pitches[0], root + 4) ||
    bar.pitches.filter((row) => includesTone(row, root + 8)).length < 4 ||
    !includesTone(after.pitches[0], root + 5) ||
    after.bass.length < 2
  )
    return false;
  const line = stage.phrase(start, 4, 'pickup-harmony');
  if (!line) return false;
  const { put, fit } = line;
  const lift = bar.pitches.slice(-2).some((row) => includesTone(row, root + 10));
  if (lift) {
    put('s', 0, fit('s', root + 8, 68), 1, 'Ah');
    put('a', 0, fit('a', root + 4, 62), 0.75, 'oo');
    put('s2', 2.75, fit('s2', root + 5, 66), 0.25, 'du');
    put('s2', 3, fit('s2', root + 5, 66), 1, 'wa');
  } else if (includesTone(after.pitches[0], root + 1)) {
    for (const t of [0, 1, 2]) put('s', t, fit('s', root + 3, 64), 0.5, 'du');
    put('s', 3, fit('s', root + 7, 67), 1, 'wa');
    put('a2', 3, fit('a2', root + 7, 56), 1, 'Mm');
  }
  return line.commit(3);
}

export function answerSpaces(
  source: ScoreProject,
  p: ScoreProject,
  stage: Phrase,
  bass: ScorePart,
  lead: ScorePart,
  guide: ScorePart,
  colours: Map<number, Colour>,
) {
  let replies = 0,
    cadences = 0;
  for (const [start, bar] of colours) {
    const next = colours.get(start + 4);
    if (next && resolvePedal(stage, bar, next)) cadences++;
    if (next && pedalPickup(stage, bar, next, lead)) replies++;
    const gap = start - 4,
      before = inBar(bass, start - 8);
    if (
      gap < 4 ||
      !stage.available(start - 8, start + 4) ||
      bass.notes.some((n) => touching(n, gap, start)) ||
      source.chords.some((c) => c.start < start && c.start + c.duration > gap) ||
      bar.bass.length < 2 ||
      before.length < 2 ||
      before.some((n) => n.duration > 0.75 || n.origin !== 'transcribed' || n.midi === null || n.lyric)
    )
      continue;
    if (
      turn(stage, lead, guide, gap, bar.bass[0].midi!, parseChord(source.key)?.pitches ?? []) ||
      echo(stage, lead, guide, gap, bar)
    )
      replies++;
  }
  if (replies || cadences)
    p.arrangement!.report.changes.push(
      '合唱在低音停顿时答了 ' + replies + ' 句，另有 ' + cadences + ' 处短和弦随低音转入长音。',
    );
}
