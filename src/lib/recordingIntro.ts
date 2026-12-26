import { applyFormCuts, remapFormSections, sourceMeasureNumbers, type FormCut } from './arrangementForm';
import { beatsPerBar } from './music';
import { recordingBasis } from './recordingArrangement';
import { ends, pc } from './recordingColours';
import { hasPitch } from './vocalDelivery';
import type { NoteEvent, RecordingIntro, ScorePart, ScoreProject } from './types';

const sound = (n: NoteEvent) => n.midi != null && n.velocity > 0;
const inside = (n: NoteEvent, a: number, b: number) => sound(n) && n.start < b && ends(n) > a;

// score_rhythm supplies a syllable for each kit hit. A changed syllable,
// hand-entered note or a lyric in a pitched part still protects the bar.
function kitSyllable(n: NoteEvent) {
  if (n.midi == null || n.origin !== 'transcribed') return false;
  return n.lyric === ([35, 36].includes(n.midi) ? 'dum' : [37, 38, 39, 40].includes(n.midi) ? 'ka' : 'ts');
}

// Repeated harmony can carry a developing bass figure or a new drum pickup.
// Pair attacks once, in order within each pitch or drum family. Allow an eighth of a beat of timing drift.
function repeatsFigure(notes: NoteEvent[], start: number, period: number, label: (m: number) => number) {
  const first = notes.filter((n) => sound(n) && n.start >= start && n.start < start + period);
  const second = notes.filter((n) => sound(n) && n.start >= start + period && n.start < start + 2 * period);
  const rest = second.sort((a, b) => a.start - b.start);
  const longest = Math.max(first.length, second.length);
  let hits = 0;
  for (const n of first.sort((a, b) => a.start - b.start)) {
    const i = rest.findIndex(
      (m) => label(m.midi!) === label(n.midi!) && Math.abs(m.start - n.start - period) <= 0.125,
    );
    if (i < 0) continue;
    rest.splice(i, 1);
    hits++;
  }
  return hits >= longest * 0.8;
}

// Compare the changes and the low downbeats, not chord names. A newly
// audible ninth on the second pass doesn't change the harmonic journey.
function loop(p: ScoreProject, lead: ScorePart, empty: number, bar: number, compact: boolean) {
  const line = lead.notes.filter(sound);
  const entrance = line.find((n) => {
    const beat = Math.floor(n.start / bar) * bar;
    const phrase = line.filter((m) => m.start >= beat && m.start < beat + bar);
    return phrase.length >= 3 || phrase.some((m) => m.duration >= bar / 2);
  });
  if (!entrance) return;
  const length = Math.floor(entrance.start / bar) - empty;
  if (length < 8 || length % 2 || (length * bar * 60) / p.tempo < 16) return;
  const band = recordingBasis(p, lead);
  if (!band?.driven || !band.bass) return;
  const half = length / 2,
    start = empty * bar,
    period = half * bar;
  const changes = (t: number) => p.chords.filter((c) => c.start >= t && c.start < t + period);
  const a = changes(start),
    b = changes(start + period);
  if (
    a.length !== b.length ||
    new Set(a.map((c) => pc(c.pitches[0]))).size < 2 ||
    a.some(
      (c, i) =>
        c.start + period !== b[i].start ||
        c.duration !== b[i].duration ||
        !c.pitches.length ||
        !b[i].pitches.length ||
        pc(c.pitches[0] - b[i].pitches[0]) !== 0 ||
        [3, 4].some(
          (d) =>
            c.pitches.some((m) => pc(m - c.pitches[0]) === d) !==
            b[i].pitches.some((m) => pc(m - b[i].pitches[0]) === d),
        ),
    )
  )
    return;
  const low = band.bass.notes.filter(hasPitch);
  const downbeat = (t: number) =>
    low
      .filter((n) => Math.abs(n.start - t) <= 0.25)
      .sort((a, b) => Math.abs(a.start - t) - Math.abs(b.start - t))[0]?.midi;
  for (let i = 0; i < half; i++) {
    const t = start + i * bar,
      left = downbeat(t),
      right = downbeat(t + period);
    if (left == null || right == null || pc(left - right)) return;
  }
  if (!compact) {
    const kit = p.parts
      .filter((v) => v.role === 'percussion')
      .flatMap((v) => v.notes.filter((n) => n.midi != null && n.midi >= 35 && n.midi <= 40));
    if (!repeatsFigure(low, start, period, pc) || !repeatsFigure(kit, start, period, (m) => Number(m >= 37)))
      return;
  }
  const keep = p.parts.flatMap((v) =>
    v.role !== 'percussion' && v !== band.bass
      ? v.notes
      : v.notes.filter(
          (n) =>
            n.origin === 'manual' ||
            n.sourceTuplet ||
            n.tieTo ||
            n.slurTo ||
            (n.lyric && (v.role !== 'percussion' || !kitSyllable(n))),
        ),
  );
  // The loop can be joined at any matching phase. Keep the opening attack,
  // ad-libs, and the entire pickup into the first sung phrase.
  for (let i = half - 1; i >= 1; i--) {
    const from = start + i * bar;
    if (keep.some((n) => inside(n, from, from + period))) continue;
    if (!a.some((c) => c.start === from)) continue;
    return { first: empty + i + 1, last: empty + i + half };
  }
}

export function recordingIntro(
  p: ScoreProject,
  lead: ScorePart,
  mode: 'recommend' | 'compact' = 'recommend',
): RecordingIntro | undefined {
  if (
    p.source.kind !== 'audio' ||
    !p.source.analysis?.quality?.arrangementDraftVersion ||
    p.source.arrangementSections ||
    lead.role !== 'lead' ||
    p.parts.some((v) => v.symbols?.length) ||
    !p.chords.length
  )
    return;
  const first = Math.min(...p.chords.map((c) => c.start));
  // An independent pickup before the first chord owns the original count-in.
  if (p.parts.some((v) => v.notes.some((n) => sound(n) && n.start < first))) return;
  const bar = beatsPerBar(p);
  const empty = Math.floor(first / bar);
  const repeat = loop(p, lead, empty, bar, mode === 'compact');
  if (empty || repeat) return { empty, ...(repeat && { repeat }) };
}

export function introChanges({ empty, repeat }: RecordingIntro) {
  const changes: string[] = [];
  if (empty) changes.push('跳过开头 ' + empty + ' 小节空拍');
  if (repeat) changes.push('省去前奏重复的第 ' + repeat.first + ' 至 ' + repeat.last + ' 小节');
  return changes;
}

/** Apply after writing the vocals, while the intro is still in source bars.
 * Downstream cuts (e.g. a piano interlude) must survive intact. */
export function shortenOpening(source: ScoreProject, draft: ScoreProject, reserved: FormCut[] = []) {
  const meta = draft.arrangement!;
  const plan = meta.options.recordingIntro;
  if (!plan) return draft;
  const part = source.parts.find((v) => v.id === meta.options.leadPartId);
  const proposal = part && recordingIntro(source, part, 'compact');
  const { empty, repeat } = plan;
  if (
    !proposal ||
    proposal.empty !== empty ||
    (!empty && !repeat) ||
    (repeat && (proposal.repeat?.first !== repeat.first || proposal.repeat?.last !== repeat.last)) ||
    meta.options.trimIntroBars
  )
    throw Error('原谱的前奏已变化，请重新选择编配长度。');
  const bar = beatsPerBar(draft);
  const map = sourceMeasureNumbers(draft);
  const cuts: FormCut[] = [];
  if (empty) cuts.push({ start: 0, end: empty * bar });
  if (repeat) cuts.push({ start: (repeat.first - 1) * bar, end: repeat.last * bar });
  const through = repeat?.last ?? empty;
  if (
    map[through] !== through + 1 ||
    map.slice(0, through).some((b, i) => b !== i + 1) ||
    cuts.some((c) => reserved.some((r) => r.start < c.end && r.end > c.start))
  )
    throw Error('前奏包含锁定小节或待核对的领唱，请保留原谱长度。');
  for (const v of draft.parts) {
    if (
      v.symbols?.length ||
      cuts.some((c) =>
        v.notes.some(
          (n) =>
            (inside(n, c.start, c.end) &&
              (c.start === 0 ||
                v.role === 'lead' ||
                !!n.sourceTuplet ||
                n.origin === 'manual' ||
                (v.role !== 'percussion' && (!!n.sourceRef || !!n.vocalTask)))) ||
            ((n.slurTo || n.tieTo) && n.start < c.end && ends(n) >= c.start),
        ),
      )
    )
      throw Error('缩短前奏会截断人声或记号，请保留原谱长度。');
  }
  const { project, segments } = applyFormCuts(draft, cuts, { leadPartId: 'solo', protectedSpans: reserved });
  const updated = structuredClone(meta);
  updated.measureMap = segments.flatMap((s) => map.slice(s.sourceStart / bar, s.sourceEnd / bar));
  if (updated.plan) {
    const sections = remapFormSections(updated.plan.sections, segments, bar);
    updated.plan.sections = sections;
    // A brief ad-lib in the opening vamp can look like a whole verse to
    // the phrase classifier. Leave the verse label at the full entrance.
    if (proposal.repeat && updated.plan.planner === 'rule' && sections.length) {
      const bars = (proposal.repeat.last - proposal.repeat.first + 1) * (repeat ? 1 : 2);
      const rest = sections.flatMap((s) => {
        const kept = Math.max(bars + 1, s.startBar);
        const length = s.startBar + s.bars - kept;
        return length > 0 ? [{ ...s, startBar: kept, bars: length }] : [];
      });
      updated.plan.sections = [
        { ...sections[0], id: 'opening-' + sections[0].id, startBar: 1, bars, kind: 'intro', label: '前奏' },
        ...rest,
      ];
    }
  }
  updated.report.changes.push(...introChanges(plan));
  project.arrangement = updated;
  return project;
}
