import type { ScorePart, ScoreProject } from './types';
import { currentBars } from './recordingComping';
import { pc, type Colour } from './recordingColours';
import type { Phrase } from './choirGesture';
import { hasPitch } from './vocalDelivery';

type Bar = ReturnType<typeof currentBars>[number];
const accents = (bar: Bar) => bar.accents.map((n) => n.start - bar.start);
const sameBass = (bar: Bar) => bar.accents.every((n) => n.midi === bar.accents[0].midi);
const voices = (bar: Bar) => bar.accents.map((n) => n.pitches.map((m) => pc(m - n.midi!)));
const inBar = (part: ScorePart, start: number) =>
  part.notes.filter((n) => n.start >= start && n.start < start + 4);
const strong = (m: number, hits: number[][]) =>
  hits.filter((row) => row.includes(m)).length >= Math.ceil(hits.length / 2);

// Keep a common tone between the upper neighbours of an inversion. The
// seventh/ninth shell over a pedal is a *different chord* from the triad
// answering it. Voting across detached attacks alone erases this change.
function colour(bar: Bar, family: Bar[]) {
  const hits = family.flatMap(voices);
  const fifth = (m: number) => hits.reduce((s, h) => s + (h.includes(m) ? 6 - h.indexOf(m) : 0), 0);
  if (strong(3, hits) && strong(7, hits) && strong(10, hits) && fifth(7) > fifth(6)) return 'minor';
  if (strong(6, hits) && strong(10, hits) && strong(3, hits)) return 'halfDim';
  const shells = hits.filter((h) => h.includes(11) && h.includes(2) && h.includes(7));
  const plain = hits.filter((h) => h.includes(4) && h.includes(7) && h.includes(0));
  if (shells.length >= 2 && plain.length >= 2 && strong(7, voices(bar))) return 'major';
}

function writePedal(stage: Phrase, bar: Bar, family: Bar[], lead: ScorePart, guide: ScorePart, next?: Bar) {
  const type = colour(bar, family);
  if (!type || family.length < 2) return false;
  const here = stage.phrase(bar.start, 4, 'pedal');
  if (!here) return false;
  const { put, fit } = here,
    root = bar.accents[0].midi!;
  const tune = inBar(lead, bar.start),
    backing = inBar(guide, bar.start);
  const sync = tune.filter(hasPitch).filter((n) => n.start % 1 === 0.5);
  const rapid = tune.filter((n) => n.duration <= 0.25).length;
  const spoken = tune.some((n) => n.vocalDelivery === 'spoken');
  const building = next && pc(next.accents[0].midi! - root) > 2 && next.start === bar.start + 4;
  const answer = backing.filter(
    (n) => n.start >= bar.start + 3 && n.duration >= 0.5 && n.start % 0.5 === 0 && hasPitch(n),
  );
  const reply = answer.length === 2 && answer[0].midi === answer[1].midi && !!building;
  const positions = accents(bar);
  const rocking =
    type === 'halfDim' &&
    ((sync.length >= 3 && backing.some((n) => n.start % 1 === 0.5)) || (spoken && sync.length && rapid < 3));
  const moving = tune.filter(hasPitch).filter((n) => n.start % 1 === 0 && pc(n.midi - root) === 1).length;
  const parallel =
    type === 'minor' &&
    sync.length >= 2 &&
    backing.filter((n) => sync.some((m) => m.start === n.start && m.midi === n.midi)).length >= 2;
  const pickup = inBar(lead, bar.start - 4).at(-1);
  const stagger =
    type === 'major' &&
    positions.length === 2 &&
    !!pickup &&
    pickup.start % 4 === 3.75 &&
    pc(pickup.midi! - root) === 3;
  const call =
    type === 'major' &&
    positions.length === 2 &&
    !stagger &&
    (tune[0]?.duration >= 0.75 || tune.some((n) => n.vocalDelivery === 'spoken'));
  const countermelody =
    backing.filter((n) => n.duration >= 0.5 && !tune.some((m) => m.start === n.start && m.midi === n.midi))
      .length >= 4;
  const returning = type === 'major' && positions.length >= 3 && (rapid >= 3 || reply) && !countermelody;
  const inner = (
    t: number,
    high: number,
    low: number,
    bass: number,
    upper = true,
    lower = true,
    treble = true,
  ) => {
    if (treble) {
      put('s', t, fit('s', root + high, 67), 0.5, 'du', 0.54);
      if (upper) put('s2', t, fit('s2', root + high, 67), 0.5, 'du', 0.34);
    }
    if (low >= 0) {
      put('a', t, fit('a', root + low, 61), 0.5, 'du', 0.48);
      if (lower) put('a2', t, fit('a2', root + low, 61), 0.5, 'du', 0.32);
    }
    put('t', t, fit('t', root + bass, 56), 0.5, 'dn', 0.52);
  };
  for (const [j, t] of positions.entries()) {
    const last = j === positions.length - 1;
    if (type === 'major') {
      const shell = voices(bar)[j].includes(11);
      const open = shell && (j === 0 ? call || spoken : returning || spoken);
      const thin = stagger && !j && tune.length < 6;
      const leadIn = tune.some((n) => n.start === bar.start + t && n.vocalDelivery === 'spoken');
      const reduced = spoken && rapid > 3 && !last && j > 0 && leadIn;
      inner(
        t,
        open ? 11 : 7,
        thin || reduced ? -1 : spoken && last && shell ? 7 : shell ? 2 : 4,
        spoken ? 7 : shell ? (open ? 7 : 11) : 0,
        !reply && !stagger,
        !(call && backing.some((n) => n.start >= bar.start + 2)),
        !reduced && !(last && countermelody),
      );
    } else if (type === 'halfDim') {
      const lift = rocking && !spoken ? !last : moving >= 2 ? j % 2 === 1 : last || (!rocking && j % 2 === 1);
      const space = family[0] === bar && j % 2 === 0;
      inner(
        t,
        lift ? 10 : 6,
        space ? -1 : rocking && ((!spoken && !last) || j === 1) ? 0 : 3,
        (lift && !(rocking && spoken && last)) || (rocking && j === 1) ? 6 : 10,
        true,
        !rocking || spoken,
        !(j === 1 && (spoken || rocking)),
      );
    } else {
      // Place the guide-tone third closest to the tenor, then turn it over
      // the fifth at the last stab. The seventh need not change register.
      inner(t, last ? 3 : 7, 10, last ? 7 : 3, true, !parallel);
    }
  }
  if (reply) {
    for (const n of answer) {
      const m = fit('s2', root + 7, 66);
      put('s2', n.start - bar.start, m, 0.5, 'da', 0.47);
      if (n.midi !== null && pc(n.midi - root) === 7) {
        put('a', n.start - bar.start, m, 0.5, 'da', 0.44);
        put('a2', n.start - bar.start, m, 0.5, 'da', 0.32);
      }
    }
  }
  if (stagger) {
    const split = Math.min(0.75, positions[1] / 2);
    const delay = here.intersects('s2', 0, split).some((n) => n.sourceRef);
    if (!delay) put('s2', 0, fit('s2', root + 7, 67), split, 'Oo');
    const desk = delay ? 's' : 's2';
    put(desk, split, fit(desk, root + 4, 62), positions[1] - split, 'oo');
  }
  if (rocking)
    for (const t of [0.5, 1.5, 2.5])
      for (const d of ['s', 's2'] as const)
        put(d, t, fit(d, root + 6, 66), t > 2 ? 0.25 : 0.5, 'eh', d === 's' ? 0.43 : 0.3, true);
  if (parallel) {
    for (const n of sync.slice(0, 2)) put('a2', n.start - bar.start, fit('a2', root, 61), 0.5, 'da');
    const mid = tune.find((n) => n.start > sync[0].start && n.start < sync[1].start && hasPitch(n));
    if (mid && mid.midi !== null) put('a2', mid.start - bar.start, fit('a2', mid.midi, 60), 0.5, 'du');
  }
  return here.commit(positions.length * 2);
}

export function compingReplies(
  source: ScoreProject,
  p: ScoreProject,
  stage: Phrase,
  lead: ScorePart,
  guide: ScorePart,
  bass: ScorePart,
  colours: Map<number, Colour>,
) {
  const bars = currentBars(source, bass).filter(sameBass);
  if (bars.length < 4 || !stage.usable || !colours.size) return;
  let count = 0;
  for (const [i, bar] of bars.entries()) {
    const family = bars.filter((b) => pc(b.accents[0].midi! - bar.accents[0].midi!) === 0);
    if (!colours.has(bar.start)) continue;
    if (writePedal(stage, bar, family, lead, guide, bars[i + 1])) count++;
  }
  if (count)
    p.arrangement!.report.changes.push('在 ' + count + ' 小节重复的低音短句里，用转位和共同音区分强弱拍。');
}
