// Offline only. Both original sources must be supplied explicitly. This
// creates a new, score-assisted draft, never an automatic evaluation input.
import { randomUUID } from 'node:crypto';
import { upperMelody } from '../src/lib/arrangementAdvisor';
import { currentVocalLayers } from '../src/lib/independentVocals';
import { beatsPerBar, validateProject } from '../src/lib/music';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

type Sung = NoteEvent & { midi: number };
const sounding = (n: NoteEvent): n is Sung => n.midi !== null && n.velocity > 0 && !n.vocalDelivery;
const end = (n: NoteEvent) => n.start + n.duration;
const tolerance = 0.25001;

// Ordered, one-to-one votes within a pitch class. No tempo fitting, no
// local stretching, no per-note register decisions and no key search.
function align(heard: Sung[], line: Sung[], bar: number, length: number) {
  const trials = [];
  for (let shift = -16; shift <= 16; shift++) {
    const offset = shift * bar;
    const start = line[0].start + offset;
    const stop = end(line.at(-1)!) + offset;
    if (start < 0 || stop > length) continue;
    const votes = new Map<Sung, Sung>();
    const bins: Sung[][] = Array.from({ length: 12 }, () => []);
    for (const n of heard) {
      if (n.start >= start - tolerance && n.start < stop + tolerance) bins[n.midi % 12].push(n);
    }
    const cursors = Array(12).fill(0);
    for (const n of line) {
      const pc = n.midi % 12,
        at = n.start + offset;
      while (bins[pc][cursors[pc]]?.start < at - tolerance) cursors[pc]++;
      const match = bins[pc][cursors[pc]];
      if (match && match.start <= at + tolerance) {
        votes.set(n, match);
        cursors[pc]++;
      }
    }
    trials.push({ offset, start, stop, votes });
  }
  const [best, next] = trials.sort((a, b) => b.votes.size - a.votes.size);
  const runnerUp = next?.votes.size ?? 0;
  if (!best || best.votes.size < 0.7 * line.length || best.votes.size - runnerUp < 0.12 * line.length)
    throw Error('无法唯一对齐主唱。请核对谱本与反复段。');
  const intervals = new Map<number, number>();
  for (const [n, m] of best.votes) {
    const delta = m.midi - n.midi;
    intervals.set(delta, (intervals.get(delta) ?? 0) + 1);
  }
  const [semitones, support] = [...intervals].sort((a, b) => b[1] - a[1])[0];
  if (support < 0.6 * best.votes.size || Math.abs(semitones) > 12) throw Error('主唱音区不明确。');
  // Require support in each local passage, including the tail. Also
  // reject an omitted verse in a long written rest between two good fits.
  for (let i = 0; i < line.length; i += 16) {
    const block = line.slice(i, line.length - i < 24 ? undefined : i + 16);
    if (block.filter((n) => best.votes.has(n)).length < block.length / 2) throw Error('局部乐句与录音不符。');
    if (i + block.length === line.length) break;
  }
  let i = 0,
    orphaned = 0;
  for (const n of heard) {
    if (n.start < best.start || n.start >= best.stop) continue;
    const t = n.start - best.offset;
    while (i < line.length && end(line[i]) < t - tolerance) i++;
    orphaned = line[i] && line[i].start <= t + tolerance ? 0 : orphaned + 1;
    if (orphaned >= 3) throw Error('原谱休止处仍有一串录音主唱，需先核对曲式。');
  }
  return { ...best, semitones, support, runnerUp };
}

export function guidedRecording(recording: ScoreProject, score: ScoreProject, partId: string) {
  for (const p of [recording, score]) {
    if (
      !p?.source ||
      'workspace' in p ||
      p.arrangement ||
      p.source.arrangementSections ||
      validateProject(p).length ||
      p.parts.some((v) => v.notes.some((n) => n.origin === 'arranged'))
    )
      throw Error('请提供两份独立的原谱，不能使用编配成品。');
  }
  const parts = recording.parts.filter((p) => p.role === 'lead');
  const quality = recording.source.analysis?.quality;
  const paper = score.parts.find((p) => p.id === partId);
  if (
    recording.source.kind !== 'audio' ||
    !quality?.arrangementDraftVersion ||
    quality.scoreGuided ||
    parts.length !== 1
  )
    throw Error('需要未经谱面辅助的单主唱录音底稿。');
  if (!paper || paper.role === 'percussion' || !['omr', 'musicxml', 'midi'].includes(score.source.kind))
    throw Error('请明确指定原谱里的人声谱表。');
  if (
    recording.timeSignature.some((v, i) => score.timeSignature[i] !== v) ||
    Math.abs(score.tempo / recording.tempo - 1) >= 0.025
  )
    throw Error('拍号或速度不匹配。');
  const lead = parts[0];
  if (
    recording.pitchReview ||
    lead.symbols?.length ||
    lead.notes.some(
      (n) =>
        n.origin !== 'transcribed' ||
        n.sourceRef ||
        n.lyric ||
        n.lyricReading ||
        n.fermata ||
        n.sourceTuplet ||
        n.graceBefore ||
        n.ornament ||
        n.articulation ||
        n.dynamic ||
        n.retainedLeadEvent ||
        n.vocalTask ||
        ('locked' in n && n.locked),
    )
  )
    throw Error('请保留手改和校对结果，另用未改动的录音底稿。');
  const line = upperMelody(paper);
  if (
    line.length < 24 ||
    !line.every(sounding) ||
    paper.notes.some((n) => n.vocalDelivery || n.vocalTask) ||
    line.some((n) => n.ornament || n.arpeggio || n.sourceTuplet || n.graceBefore || n.fermata)
  )
    throw Error('需要至少 24 个有调起音，暂不支持特殊奏法。');
  const heard = lead.notes.filter(sounding).sort((a, b) => a.start - b.start);
  const bar = beatsPerBar(recording);
  const { start, stop, offset, votes, semitones, support, runnerUp } = align(
    heard,
    line,
    bar,
    recording.measures * bar,
  );
  const kept = lead.notes.filter((n) => end(n) <= start || n.start >= stop);
  const outside = new Set(kept.map((n) => n.id));
  for (const n of lead.notes) {
    if (!outside.has(n.id) && (n.start < start || end(n) > stop || n.vocalDelivery))
      throw Error('交接处会切断长音或覆盖念白。');
    for (const link of [n.tieTo, n.slurTo]) {
      if (link && outside.has(n.id) !== outside.has(link)) throw Error('交接处有跨界连线。');
    }
  }
  const ids = new Map(
    line.map((n, i) => {
      const m = votes.get(n);
      const same =
        m && m.start === n.start + offset && m.duration === n.duration && m.midi === n.midi + semitones;
      return [n.id, same ? m.id : 'guide-' + i];
    }),
  );
  if (new Set([...outside, ...ids.values()]).size !== line.length + kept.length)
    throw Error('主唱音符编号冲突。');
  const written = line.map((n) => {
    const note: NoteEvent = {
      id: ids.get(n.id)!,
      start: n.start + offset,
      duration: n.duration,
      midi: n.midi + semitones,
      velocity: votes.get(n)?.velocity ?? n.velocity,
      origin: 'transcribed',
      voice: '1',
      staff: 1,
    };
    if (n.writtenPitch)
      note.writtenPitch = { ...n.writtenPitch, octave: n.writtenPitch.octave + semitones / 12 };
    for (const link of ['tieTo', 'slurTo'] as const) {
      if (n[link]) note[link] = ids.get(n[link]);
    }
    for (const key of ['lyric', 'lyricReading', 'articulation', 'dynamic', 'dynamicScope'] as const)
      if (n[key]) Object.assign(note, { [key]: n[key] });
    return note;
  });
  const draft = structuredClone(recording);
  draft.id = 'guide-' + randomUUID();
  const target = draft.parts.find((part) => part.id === lead.id)!;
  target.notes = structuredClone([...kept, ...written].sort((a, b) => a.start - b.start));
  delete target.stemUrl;
  const label = `主唱采用原谱「${paper.name}」的上声部，伴奏来自录音。这份底稿含原谱辅助。`;
  draft.source.engine = '录音底稿 + 原谱上声部';
  draft.source.warnings = [label, ...draft.source.warnings];
  draft.source.reviewPending = true;
  delete draft.source.pipeline;
  // Drop the old lead's model evidence. Retain only arrangement evidence
  // whose anchors are still current on the derived source.
  const a = draft.source.analysis!;
  const retained = Object.fromEntries(
    Object.entries(quality).filter(([k]) =>
      /^(accompaniment|arrangementDraft|bass|drum|harmony|opening|rhythm|comping|strum|backingHarmony)/.test(
        k,
      ),
    ),
  );
  draft.source.analysis = {
    rhythm: a.rhythm,
    comping: a.comping,
    ensembleColours: a.ensembleColours,
    ...('backingHarmony' in a ? { backingHarmony: a.backingHarmony } : {}),
    openingTexture: a.openingTexture,
    openingRhythm: a.openingRhythm,
    independentVocals: a.independentVocals,
    transforms: [label],
    quality: { ...retained, scoreGuided: true },
  };
  if (a.independentVocals) {
    a.independentVocals.phrases = currentVocalLayers(draft, target);
    delete a.independentVocals.upperTurns;
  }
  if (validateProject(draft).length) throw Error('辅助底稿未通过工程校验。');
  return {
    draft,
    report: {
      partId,
      offsetBeats: offset,
      semitones,
      matched: votes.size,
      proposed: line.length,
      registerVotes: support,
      runnerUp,
      kept: kept.length,
      replaced: lead.notes.length - kept.length,
    },
  };
}
