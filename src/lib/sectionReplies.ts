import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { byStart, ends } from './recordingColours';
import { hasPitch } from './vocalDelivery';

type Pitch = NoteEvent & { midi: number };
type Desk = { v: ScorePart; events: Pitch[] };
type Span = { start: number; end: number };
const touches = (n: NoteEvent, a: number, b: number) => n.start < b - 1e-6 && ends(n) > a + 1e-6;
const clean = (n: NoteEvent): n is Pitch =>
  hasPitch(n) &&
  n.velocity > 0 &&
  n.origin === 'transcribed' &&
  !n.tieTo &&
  !n.slurTo &&
  !n.lyric &&
  !n.sourceTuplet &&
  !n.graceBefore &&
  !n.ornament;

// A response needs its own recorded line. The tune can confirm a familiar
// contour and rhythm, but cannot supply even one pitch to the response.
function echoes(voice: Pitch[], phrase: Pitch[]) {
  let count = 0,
    prior = -Infinity;
  for (let j = 0; j + phrase.length <= voice.length; j++) {
    const m = voice[j];
    if (m.start < prior || m.midi !== phrase[0].midi) continue;
    if (
      !phrase.every((n, i) => {
        const b = voice[j + i];
        return (
          n.midi === b.midi &&
          Math.abs(n.start - phrase[0].start - (b.start - m.start)) <= 0.25 &&
          Math.abs(b.duration - n.duration) <= 0.5
        );
      })
    )
      continue;
    if (++count === 2) return true;
    prior = ends(voice[j + phrase.length - 1]);
  }
  return false;
}

// Run on the uncut clock, before filling the remaining desks with vowels.
// A backing-dominant interval may support a reply from the *backing stem*.
// Never undo a listener veto or assign a withheld event to another Solo.
export function seatSectionReplies(source: ScoreProject, p: ScoreProject, desks: Desk[], runs: Span[]) {
  const data = source.source.analysis;
  const binding = data?.independentVocals;
  const opts = p.arrangement?.options;
  if (
    source.source.kind !== 'audio' ||
    !opts ||
    opts.vocalWriting !== 'ensemble-2' ||
    opts.ensemble?.Solo !== 1 ||
    opts.assignGroupResponse ||
    opts.difficulty === 'easy' ||
    binding?.version !== 'independent-vocals-1' ||
    binding.partId !== opts.leadPartId ||
    binding.bpm !== source.tempo ||
    binding.offsetSeconds !== data?.rhythm?.offsetSeconds ||
    p.measures !== source.measures ||
    source.timeSignature.join('/') !== '4/4'
  )
    return 0;
  const guide = source.parts.find((v) => v.id === binding.backingPartId && v.role === 'harmony');
  const solo = p.parts.find((v) => v.role === 'lead');
  if (
    !guide ||
    guide.muted ||
    !guide.volume ||
    guide.roleSource !== 'model' ||
    !solo ||
    guide.symbols?.length
  )
    return 0;
  const backing = guide.notes.slice().sort(byStart);
  const sung = solo.notes.filter(clean).sort(byStart);
  const vetoes = data?.leadOwnership?.intervals ?? [];
  const bass = p.parts.find((v) => v.role === 'bass')?.notes.filter(hasPitch) ?? [];
  let count = 0;
  for (let i = 0; i + 2 < backing.length; i++) {
    const phrase = backing.slice(i, i + 3);
    if (!phrase.every(clean)) continue;
    const at = phrase[0].start,
      stop = ends(phrase[2]);
    if (
      stop - at > 4 ||
      stop - at < 1.5 ||
      !runs.some((r) => r.start <= at && r.end >= stop) ||
      new Set(phrase.map((n) => n.midi)).size < 3 ||
      phrase.some(
        (n, j) =>
          n.duration < 0.5 ||
          (j > 0 &&
            (Math.abs(n.midi - phrase[j - 1].midi) > 7 ||
              n.start < ends(phrase[j - 1]) ||
              n.start - ends(phrase[j - 1]) > 0.25)),
      ) ||
      solo.notes.some((n) => n.midi != null && touches(n, at, stop)) ||
      vetoes.some((r) => r.reason !== 'backing-dominant' && r.startBeat < stop && r.endBeat > at)
    )
      continue;
    const line = phrase.map((n) => ({ ...n, midi: n.midi + opts.transpose }));
    if (
      !echoes(sung, line) ||
      line.some((n) => bass.some((b) => touches(b, n.start, ends(n)) && b.midi >= n.midi - 1))
    )
      continue;
    const rangeLow = Math.min(...line.map((n) => n.midi)),
      rangeHigh = Math.max(...line.map((n) => n.midi));
    const choice = desks
      .map(({ v, events }, j) => {
        const window = events.filter((n) => touches(n, at - 0.5, stop + 0.5));
        if (
          !v.range ||
          v.range[0] > rangeLow ||
          v.range[1] < rangeHigh ||
          window.length ||
          desks.some(
            (d, h) =>
              h !== j &&
              d.events.some(
                (n) => touches(n, at, stop) && (h < j ? n.midi <= rangeHigh : n.midi >= rangeLow),
              ),
          )
        )
          return;
        return {
          j,
          cost: (v.id.endsWith('2') ? 0 : 3) + Math.abs(rangeLow + rangeHigh - v.range[0] - v.range[1]) / 2,
        };
      })
      .filter((v) => !!v)
      .sort((a, b) => a.cost - b.cost)[0];
    if (!choice) continue;
    const row = desks[choice.j];
    row.events.push(
      ...line.map((n) => ({
        id: 'response-' + row.v.id + '-' + n.id,
        start: n.start,
        midi: n.midi,
        duration: n.duration,
        sourceRef: n.id,
        origin: 'arranged' as const,
        velocity: n.velocity * 0.9,
        vocalTask: 'recorded-harmony' as const,
        lyric: 'Oo',
      })),
    );
    count++;
    i += 2;
  }
  return count;
}
