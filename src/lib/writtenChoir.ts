import { beatsPerBar, newId } from './music';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './types';

export function writtenChoirOptions(source: ScoreProject): ArrangementOptions | undefined {
  // Do not promote a guessed vocal stem or a backing instrument to an authored line.
  if (source.source.kind === 'audio' || source.source.kind === 'demo') return;
  const leads = source.parts.filter((p) => p.role === 'lead');
  if (
    leads.length !== 1 ||
    !source.parts.every(
      (p) =>
        p.roleSource === 'manual' &&
        (p.role === 'lead' || p.role === 'harmony' || p.role === 'bass') &&
        p.notes.some((n) => n.midi !== null && n.velocity > 0),
    )
  )
    return;
  if (source.parts.filter((p) => p.role === 'harmony').length < 2) return;
  return {
    engine: 'written-choir',
    leadPartId: leads[0].id,
    preset: 'solo-satb',
    transpose: 0,
    style: 'choral',
    percussion: false,
    difficulty: 'advanced',
  };
}

type Pair = { part: ScorePart; first: NoteEvent; second: NoteEvent };
const end = (n: NoteEvent) => n.start + n.duration;

// Look for a repeated, coordinated two-note vowel. A new word, a tie or a
// second voice on either note would make its internal boundary unsafe to move.
function responses(project: ScoreProject) {
  const byBeat = new Map<number, Pair[]>();
  for (const part of project.parts.filter((p) => p.role === 'harmony')) {
    const connected = new Set(part.notes.flatMap((n) => [n.tieTo, n.slurTo]));
    const eligible = (n: NoteEvent) =>
      n.midi !== null &&
      n.velocity > 0 &&
      n.duration === 1 &&
      !n.tieTo &&
      !n.slurTo &&
      !connected.has(n.id) &&
      !n.sourceTuplet &&
      !n.sourceRef &&
      !n.ornament &&
      !n.fermata &&
      !n.articulation &&
      !n.arpeggio;
    const line = part.notes.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < line.length; i++) {
      const first = line[i - 1],
        second = line[i];
      if (
        !eligible(first) ||
        !eligible(second) ||
        end(first) !== second.start ||
        !Number.isInteger(first.start) ||
        !/^(?:h?oo+h?|h?mm+|ah+|oh+)$/i.test(first.lyric?.trim() ?? '') ||
        second.lyric?.trim() ||
        second.dynamic ||
        first.midi === second.midi ||
        Math.abs(first.midi! - second.midi!) > 5
      )
        continue;
      if (line.some((n) => n !== first && n !== second && n.start < end(second) && end(n) > first.start))
        continue;
      const pairs = byBeat.get(first.start) ?? [];
      pairs.push({ part, first, second });
      byBeat.set(first.start, pairs);
    }
  }
  return byBeat;
}

function findAnswer(p: ScoreProject) {
  const bar = beatsPerBar(p);
  const entries = responses(p);
  for (const [beat, voices] of entries) {
    if (voices.length !== 2 || (beat % bar) + 2 > bar) continue;
    const [top, low] = voices.slice().sort((a, b) => b.first.midi! - a.first.midi!);
    if (top.first.midi! <= low.first.midi! || top.second.midi! <= low.second.midi!) continue;
    const repeat = (pair: Pair, offset: number) =>
      entries
        .get(beat + bar * offset)
        ?.find(
          (v) =>
            v.part === pair.part && v.first.midi === pair.first.midi && v.second.midi === pair.second.midi,
        );
    // First statement as written, then the lower singer resolves early and
    // the upper singer answers late. Endpoints and all pitches stay intact.
    const ahead = repeat(low, 1),
      behind = repeat(top, 2);
    if (!ahead || !behind || !repeat(top, 1) || !repeat(low, 2)) continue;
    const changes = [
      [ahead, -0.5],
      [behind, 0.5],
    ] as const;
    if (
      changes.some(([pair, shift]) => {
        const mid = pair.second.start;
        const pitch = shift < 0 ? pair.second.midi! : pair.first.midi!;
        const start = Math.min(mid, mid + shift),
          finish = Math.max(mid, mid + shift);
        return (
          p.chords.some((c) => c.start >= start && c.start <= finish && c.start !== pair.first.start) ||
          p.parts.some(
            (other) =>
              other !== pair.part &&
              other.notes.some(
                (n) =>
                  n.midi !== null &&
                  n.start < finish &&
                  end(n) > start &&
                  [1, 13].includes(Math.abs(n.midi - pitch)),
              ),
          )
        );
      })
    )
      continue;
    const startBar = 1 + Math.floor(beat / bar);
    return {
      changes,
      first: startBar,
      last: startBar + 2,
      reason: `第 ${startBar + 1} 小节 ${low.part.shortName} 提前半拍换音，第 ${startBar + 2} 小节 ${top.part.shortName} 晚半拍回应。其余分谱保持原样。`,
    };
  }
}

export function writtenChoirAnswer(source: ScoreProject) {
  const answer = findAnswer(source);
  if (answer) return { first: answer.first + 1, last: answer.last, reason: answer.reason };
}

export function arrangeWrittenChoir(source: ScoreProject, options: ArrangementOptions): ScoreProject {
  const original = writtenChoirOptions(source);
  if (
    !original ||
    original.leadPartId !== options.leadPartId ||
    options.transpose ||
    options.percussion ||
    options.trimIntroBars ||
    options.recordingIntro ||
    options.omitNarrationAfter ||
    options.upperMelody ||
    options.divisi?.length ||
    options.vpSourceId ||
    options.ensemble ||
    options.preset !== 'solo-satb' ||
    options.policy ||
    ![0, 1].includes(options.variant ?? 0)
  )
    throw Error('请保留原合唱谱的主唱、分部、原调和长度。');
  const p = structuredClone(source);
  p.id = newId();
  p.createdAt = p.updatedAt = new Date().toISOString();
  const change = options.variant ? findAnswer(p) : undefined;
  if (options.variant && !change) throw Error('没有找到适合错开换音的重复接唱句。原编配已保留。');
  for (const [{ first, second }, shift] of change?.changes ?? []) {
    first.duration += shift;
    second.start += shift;
    second.duration -= shift;
    first.origin = second.origin = 'arranged';
  }
  const reason = change?.reason ?? `沿用原谱的 ${p.parts.length} 行分谱，保留音高、节奏和分部。`;
  p.arrangement = {
    options: { ...original, variant: options.variant },
    report: { changes: [reason], warnings: [], ranges: [] },
    decision: {
      reason,
      considered: 1,
      preview: change
        ? { first: Math.max(1, change.first - 1), last: Math.min(p.measures, change.last + 1) }
        : { first: 1, last: Math.min(p.measures, 4) },
    },
  };
  return p;
}
