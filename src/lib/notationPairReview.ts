import { isRecognizedLeadEvent } from './leadEventIdentity';
import { beatsPerBar } from './music';
import type { NoteEvent, ScoreProject, VocalNotationPair } from './types';

export type PairMode = 'raw' | 'merged';
export type ReviewedPair = VocalNotationPair & {
  clipId: string;
  startSeconds: number;
  endSeconds: number;
  startBeatOnRecording: number;
  endBeatOnRecording: number;
};
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

/** A raw two-note observation is audition material, including when it belongs to a rejected line. */
export function selectNotationPairs(p: ScoreProject, first: number, last: number): ReviewedPair[] {
  const a = p.source.analysis,
    data = a?.notationPairReview,
    anchors = a?.leadEventAnchors,
    audio = p.originalAudio;
  const src = a?.game?.inference as { sourceSha256?: unknown } | undefined;
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first < 1 ||
    last < first ||
    last > p.measures ||
    last - first >= 4 ||
    p.source.kind !== 'audio' ||
    !audio ||
    !Number.isFinite(audio.duration) ||
    audio.duration <= 0 ||
    !Number.isFinite(audio.offsetSeconds) ||
    !Number.isFinite(audio.tempo) ||
    audio.tempo !== p.tempo ||
    p.tempo <= 0 ||
    p.parts.some((v) => v.symbols?.some((s) => s.tool.startsWith('tempo-'))) ||
    data?.version !== 'vocal-pair-review-1' ||
    data.partId !== 'game-vocals' ||
    anchors?.version !== 'lead-event-anchors-1' ||
    anchors.partId !== data.partId ||
    !digest(data.uploadSha256) ||
    anchors.uploadSha256 !== data.uploadSha256 ||
    !digest(data.sourceVocalSha256) ||
    src?.sourceSha256 !== data.sourceVocalSha256 ||
    !Array.isArray(data.pairs) ||
    data.pairs.length > 512 ||
    !Array.isArray(anchors.notes) ||
    anchors.notes.length > 100_000
  )
    return [];
  const part = p.parts.find((s) => s.id === data.partId && s.role === 'lead');
  if (!part) return [];
  const notes = new Map(part.notes.map((n) => [n.id, n])),
    fixed = new Map(anchors.notes.map((n) => [n?.noteId, n]));
  if (
    notes.size !== part.notes.length ||
    fixed.size !== anchors.notes.length ||
    new Set(data.pairs.map((n) => n?.noteId)).size !== data.pairs.length
  )
    return [];
  const bar = beatsPerBar(p),
    lo = (first - 1) * bar,
    hi = last * bar,
    seen = new Set<string>(),
    out: ReviewedPair[] = [];
  for (const row of data.pairs) {
    if (!row || !Array.isArray(row.raw) || row.raw.length !== 2) return [];
    for (const e of row.raw) {
      if (
        !e ||
        typeof e.id !== 'string' ||
        !/^game-\d{1,8}$/.test(e.id) ||
        seen.has(e.id) ||
        !Number.isInteger(e.midi) ||
        e.midi < 0 ||
        e.midi > 127 ||
        !Number.isSafeInteger(e.startMs) ||
        !Number.isSafeInteger(e.endMs) ||
        e.startMs < 0 ||
        e.endMs <= e.startMs ||
        e.endMs > Math.round(audio.duration * 1000) + 1
      )
        return [];
      seen.add(e.id);
    }
    const [x, y] = row.raw,
      n = notes.get(row.noteId),
      z = fixed.get(row.noteId);
    if (
      !n ||
      !z ||
      !isRecognizedLeadEvent(n) ||
      n.velocity <= 0 ||
      n.graceBefore?.length ||
      n.ornament ||
      n.tieTo ||
      n.articulation ||
      n.fermata ||
      n.midi !== row.midi ||
      n.start !== row.startBeat ||
      n.duration !== row.durationBeats ||
      row.midi !== z.midi ||
      row.midi !== y.midi ||
      y.midi - x.midi < 1 ||
      y.midi - x.midi > 3 ||
      x.startMs >= y.startMs ||
      Math.abs(x.endMs - y.startMs) > 25 ||
      row.noteId !== `${x.id}~${y.id}` ||
      Number(y.id.slice(5)) !== Number(x.id.slice(5)) + 1 ||
      z.startMs !== x.startMs ||
      z.endMs !== y.endMs ||
      n.start < lo - 1e-6 ||
      n.start >= hi - 1e-6 ||
      part.notes.some((v) => v.tieTo === n.id)
    )
      continue;
    const beat = (s: number) => ((s - audio.offsetSeconds) * audio.tempo!) / 60;
    const startSeconds = Math.max(0, audio.offsetSeconds, x.startMs / 1000 - 0.3),
      endSeconds = Math.min(
        audio.duration,
        y.endMs / 1000 + 0.35,
        audio.offsetSeconds + (p.measures * bar * 60) / audio.tempo!,
      );
    if (startSeconds > x.startMs / 1000 + 1e-6 || endSeconds < y.endMs / 1000 - 1e-6) continue;
    out.push({
      ...row,
      clipId: `observed-${row.noteId}`,
      startSeconds,
      endSeconds,
      startBeatOnRecording: beat(startSeconds),
      endBeatOnRecording: beat(endSeconds),
    });
  }
  return out.sort((a, b) => a.startBeat - b.startBeat);
}

/** Keep the first and last measured instant fixed. No choral mix, quantization or leading sample from elsewhere. */
export function pairAudition(p: ScoreProject, row: ReviewedPair, mode: PairMode): ScoreProject {
  const { tempo, offsetSeconds } = p.originalAudio!,
    [x, y] = row.raw;
  const observations = mode === 'raw' ? row.raw : [{ ...y, startMs: x.startMs }];
  const notes: NoteEvent[] = observations.map((e, i) => ({
    id: `audition-${i}`,
    midi: e.midi,
    start: ((e.startMs / 1000 - offsetSeconds) * tempo!) / 60,
    duration: ((e.endMs - e.startMs) * tempo!) / 60000,
    velocity: 0.7,
  }));
  return {
    version: 1,
    id: 'vocal-pair-audition',
    title: '',
    composer: '',
    key: p.key,
    timeSignature: p.timeSignature,
    tempo: tempo!,
    measures: p.measures,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    source: { kind: 'manual', warnings: [] },
    chords: [],
    parts: [
      {
        id: 'audition',
        name: '总人声观测',
        shortName: '',
        role: 'lead',
        instrument: 'choir_aahs',
        program: 52,
        clef: 'treble',
        color: '#73523c',
        volume: 0.9,
        solo: true,
        muted: false,
        pan: 0,
        notes,
      },
    ],
  };
}
