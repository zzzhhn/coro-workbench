import { applyFormCuts, remapFormSections, sourceMeasureNumbers, type FormCut } from './arrangementForm';
import { currentVocalLayers } from './independentVocals';
import { beatsPerBar } from './music';
import { includesTone } from './recordingColours';
import { hasPitch } from './vocalDelivery';
import type { NoteEvent, ScoreProject } from './types';

const end = (n: { start: number; duration: number }) => n.start + n.duration;
function plain(n: NoteEvent) {
  return (
    hasPitch(n) &&
    n.origin === 'arranged' &&
    !n.sourceRef &&
    !n.vocalTask &&
    !n.slurTo &&
    !n.tieTo &&
    !n.dynamic &&
    !n.fermata &&
    !n.writtenPitch &&
    !n.graceBefore &&
    !n.arpeggio &&
    !n.ornament &&
    !n.articulation &&
    !n.sourceTuplet &&
    !n.lyricReading &&
    !n.retainedLeadEvent &&
    (!n.lyric?.trim() || /^(?:o+h?|ah|hmm)$/i.test(n.lyric.trim()))
  );
}

/**
 * A trailing analysis chord can outlive every measured part. A breath
 * planner then re-attacks the same pad several times with no new musical
 * event. Let the choir release at its first breath instead. Only an
 * automatic, static outro with no source attacks can be shortened.
 */
export function settleHeldOutro(source: ScoreProject, draft: ScoreProject, reserved: FormCut[] = []) {
  const meta = draft.arrangement;
  const options = meta?.options;
  const outro = meta?.plan?.sections.at(-1);
  if (
    !meta ||
    !options ||
    !outro ||
    meta.plan?.planner !== 'rule' ||
    outro.texture !== 'pad' ||
    outro.kind !== 'outro' ||
    outro.bars < 3 ||
    outro.startBar + outro.bars !== draft.measures + 1 ||
    beatsPerBar(source) !== beatsPerBar(draft) ||
    source.source.kind !== 'audio' ||
    !source.source.analysis?.quality?.arrangementDraftVersion ||
    options.vocalWriting !== 'ensemble-2' ||
    options.policy !== 'local-1' ||
    options.formPlan ||
    options.grooveEndBar ||
    options.omitNarrationAfter ||
    options.trimIntroBars ||
    meta.locks?.length ||
    source.parts.some((v) => v.symbols?.length) ||
    draft.parts.some((v) => v.symbols?.length)
  )
    return draft;
  const bar = beatsPerBar(draft);
  const first = outro.startBar - 1;
  const from = first * bar;
  const map = sourceMeasureNumbers(draft);
  const original = map[first];
  if (!original || map.at(-1) !== source.measures || map.slice(first).some((m, i) => m !== original + i))
    return draft;
  const seam = (original - 1) * bar;
  const solo = draft.parts.find((p) => p.id === 'solo' && p.role === 'lead');
  const lead = source.parts.find((v) => v.id === options.leadPartId);
  if (
    !solo ||
    !lead ||
    lead.role !== 'lead' ||
    reserved.some((r) => r.end > seam) ||
    source.parts.some((v) => v.notes.some((n) => end(n) > seam && (n.midi != null || n.origin === 'manual'))) ||
    source.chords.some((c) => c.start >= seam) ||
    source.source.arrangementSections?.some((s) => s.startBar + s.bars > original && s.kind !== 'outro') ||
    currentVocalLayers(source, lead).some((p) => p.notes.some((n) => end(n) > seam))
  )
    return draft;
  const chord = draft.chords.at(-1);
  if (!chord || chord.start > from || end(chord) - from < 3 * bar || ((end(chord) - from) * 60) / draft.tempo < 9)
    return draft;

  const choir = new Map<string, NoteEvent>();
  let release = Infinity;
  let breaths = 0;
  for (const v of draft.parts) {
    if (v.notes.some((n) => ((n.slurTo || n.tieTo) && end(n) >= from) || (n.origin === 'manual' && end(n) > from)))
      return draft;
    const tail = v.notes.filter((n) => n.midi !== null && end(n) > from).sort((a, b) => a.start - b.start);
    if (!tail.length) continue;
    const n = tail[0];
    if (
      v.role !== 'harmony' ||
      n.start !== from ||
      n.duration < bar ||
      !hasPitch(n) ||
      !includesTone(chord.pitches, n.midi) ||
      tail.some(
        (t, i) =>
          !plain(t) ||
          t.midi !== n.midi ||
          end(t) > end(chord) ||
          (i > 0 && (t.start <= end(tail[i - 1]) || t.start - end(tail[i - 1]) > 1)),
      )
    )
      return draft;
    if (tail.length > 1) breaths++;
    choir.set(v.id, n);
    release = Math.min(release, end(n));
  }
  if (
    breaths < 2 ||
    new Set([...choir.values()].map((n) => n.midi! % 12)).size < 3 ||
    end(chord) - release < bar ||
    release <= from ||
    !Number.isFinite(release)
  )
    return draft;
  // Leave room for a consonant at the end of the last retained measure.
  const measures = Math.ceil(release / bar);
  release = Math.min(release, measures * bar - 0.25);
  if (measures >= draft.measures || measures * bar >= end(chord)) return draft;
  const parts = draft.parts.map((v) => {
    const held = choir.get(v.id);
    if (!held) return v;
    return {
      ...v,
      notes: v.notes
        .filter((n) => n.start < from || n === held)
        .map((n) => (n === held ? { ...n, duration: release - from } : n)),
    };
  });
  const { project, segments } = applyFormCuts(
    { ...draft, parts },
    [{ start: measures * bar, end: draft.measures * bar }],
    { leadPartId: solo.id },
  );
  const next = structuredClone(meta);
  next.measureMap = map.slice(0, measures);
  if (next.plan) next.plan.sections = remapFormSections(next.plan.sections, segments, bar);
  next.report.changes.push('尾声只剩同一个和弦，合唱在第一次换气前渐弱收住。原曲总谱保留完整长度。');
  project.source.warnings = [...draft.source.warnings];
  for (const v of project.parts)
    if (choir.has(v.id)) v.symbols = [{ tool: 'diminuendo', staff: 1, beat: from, endBeat: release }];
  project.arrangement = next;
  return project;
}
