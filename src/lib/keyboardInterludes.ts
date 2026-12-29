import { applyFormCuts, proposeInterludeCuts, remapFormSections } from './arrangementForm';
import type { InterludeContext } from './arrangeSourceInterludes';
import { movingLine } from './lyricalBass';
import { byStart, ends, pc } from './recordingColours';
import type { NoteEvent, ScoreProject } from './types';
import { MIN_BREATH_SECONDS, awkwardVocalLeap, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';

const span = (n: NoteEvent) => ({ start: n.start, end: ends(n) });

/** A break has to be heard, not just missing from the vocal decoder. The
 * opening statement and the pickup into the singer's return are mandatory.
 * The length selector can preview this on the source; the actual splice is
 * scored with the assigned singers, including both halves of a duet. */
export function keyboardBreaks(
  source: ScoreProject,
  leadId: string,
  draft?: ScoreProject,
  context?: InterludeContext,
) {
  const bars = movingLine(source);
  const lead = source.parts.find((v) => v.id === leadId && v.role === 'lead');
  if (!bars || !lead || lead.muted || !lead.volume || source.parts.some((v) => v.symbols?.length)) return [];
  const voices = draft?.parts.filter((v) => v.role === 'lead') ?? [lead];
  const backing = draft?.parts.filter((v) => v.role !== 'lead') ?? source.parts.filter((v) => v !== lead);
  const melody = { ...voices[0], notes: voices.flatMap((v) => v.notes).sort(byStart) };
  if (!melody.notes.length || backing.some((v) => v.symbols?.length)) return [];
  const protectedSpans = [
    ...(context?.protectedSpans ?? []),
    ...source.parts.flatMap((v) =>
      v.notes
        .filter(
          (n) =>
            n.midi != null &&
            (v.role === 'lead' || v.role === 'harmony' || n.origin === 'manual' || n.lyric?.trim()),
        )
        .map(span),
    ),
    ...backing.flatMap((v) =>
      v.notes
        .filter(
          (n) =>
            n.sourceRef ||
            n.retainedLeadEvent ||
            n.tieTo ||
            n.slurTo ||
            n.sourceTuplet ||
            n.origin === 'manual' ||
            n.vocalTask,
        )
        .map(span),
    ),
  ];
  const old = context?.priorMap;
  const retainedBars = Math.max(4, Math.min(6, Math.round((14 * source.tempo) / 240)));
  const project = { ...(draft ?? source), parts: [melody, ...backing] };
  return proposeInterludeCuts(project, {
    leadPartId: melody.id,
    protectedSpans,
    minimumSilentBars: retainedBars + 2,
    retainedBars,
    cutCost(cut, r) {
      const pickup = melody.notes.find((n) => n.start >= r.start && n.midi != null);
      if (
        !pickup ||
        ((pickup.start - r.start) * 60) / source.tempo < 18 ||
        cut.start - r.start < 8 ||
        pickup.start - cut.end < 4 ||
        protectedSpans.some((s) => s.start < r.end && s.end > r.start)
      )
        return Infinity;
      const floor = Math.floor(pickup.start / 4) * 4;
      for (let t = r.start; t < floor; t += 4) {
        const bar = bars.get(t);
        if (
          !bar?.chords.length ||
          !bar.piano ||
          !bar.piano.keys.some((row) => row.some(([, w, on]) => on != null && w >= 35))
        )
          return Infinity;
      }
      // Reward a pivot with common tones and a consonant low movement.
      const before = source.chords.find((c) => c.start < cut.start && ends(c) >= cut.start);
      const after = source.chords.find((c) => c.start <= cut.end && ends(c) > cut.end);
      if (!before || !after) return Infinity;
      const shared = new Set(before.pitches.map(pc).filter((m) => after.pitches.some((k) => pc(k) === m)));
      let cost = -8 * shared.size;
      const first = bars.get(cut.start - 4)!,
        last = bars.get(cut.end)!;
      const low = first.bass.filter((n) => n.start < cut.start).at(-1)?.midi;
      const next = last?.bass.find((n) => ends(n) > cut.end)?.midi;
      if (low != null && next != null && [5, 6, 7].includes(pc(next - low))) cost += 8;
      if (old?.some((bar, i) => bar === cut.start / 4 && old[i + 1] === cut.end / 4 + 1)) cost -= 10000;
      return cost;
    },
  });
}

export function compactKeyboardBreaks(source: ScoreProject, draft: ScoreProject, context?: InterludeContext) {
  const meta = draft.arrangement!;
  const o = meta.options;
  if (
    o.sourceInterludes !== 'compact' ||
    o.engine !== 'lyrical' ||
    o.vocalWriting !== 'ensemble-2' ||
    o.recordingFeel !== 'flowing' ||
    o.balladPhrasing !== 'source-phrases' ||
    !o.leadPartId ||
    o.vocalSplit ||
    o.accompanimentIds?.length ||
    draft.measures !== source.measures ||
    meta.measureMap
  )
    return draft;
  const proposals = keyboardBreaks(source, o.leadPartId, draft, context);
  if (!proposals.length) return draft;
  const cuts = proposals.map((p) => p.cut);
  const lead = draft.parts.find((v) => v.role === 'lead')!;
  const { project, segments } = applyFormCuts(draft, cuts, {
    leadPartId: lead.id,
    protectedSpans: context?.protectedSpans,
  });
  const result = structuredClone(meta);
  result.measureMap = segments.flatMap((s) =>
    Array.from({ length: (s.sourceEnd - s.sourceStart) / 4 }, (_, i) => s.sourceStart / 4 + i + 1),
  );
  if (result.plan) result.plan.sections = remapFormSections(result.plan.sections, segments, 4);
  project.arrangement = result;
  const breath = Math.ceil(((MIN_BREATH_SECONDS * project.tempo) / 60) * 4) / 4;
  for (const { targetStart: t } of segments.slice(1)) {
    for (const v of project.parts) {
      if (v.role === 'percussion' || v.role === 'lead') continue;
      const left = v.notes.filter((n) => n.start < t).at(-1);
      const right = v.notes.find((n) => n.start >= t);
      if (!left || !right) continue;
      if (right.start - ends(left) < breath) {
        // Let a short lead-in sing through the join. A held pad can give
        // up its release, but an eighth-note pickup must not disappear.
        const through = vocalPhrases(v.notes, project.tempo).find((r) => r.start < t && r.end > t);
        const over =
          through && ((through.end - through.start) * 60) / project.tempo > phraseLimitSeconds(o.difficulty);
        if (!left.sourceRef && !left.vocalTask && right.start - left.start >= breath + 0.5) {
          left.duration = right.start - breath - left.start;
        } else if (over) return draft;
      }
      const gap = right.start - ends(left);
      if (awkwardVocalLeap(v, left, right, gap, (60 * gap) / project.tempo, 4)) return draft;
    }
  }
  for (const cut of cuts)
    result.report.changes.push(
      '钢琴间奏保留起句与主唱再入，省去原谱第 ' + (cut.start / 4 + 1) + ' 至 ' + cut.end / 4 + ' 小节。',
    );
  return project;
}
