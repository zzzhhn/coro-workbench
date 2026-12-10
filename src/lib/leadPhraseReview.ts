import { beatsPerBar } from './music';
import type {
  LeadPhraseReasonCode,
  LeadPhraseReview,
  LeadPhraseReviewItem,
  ScoreProject,
} from './types';

export const LEAD_PHRASE_REVIEW_VERSION = 'lead-phrases-1';
export const MAX_LEAD_PHRASE_CARDS = 3;

export const LEAD_PHRASE_REASONS: readonly LeadPhraseReasonCode[] = [
  'voice-identity',
  'octave',
  'unstable-target',
  'reattack',
  'timing',
  'insufficient-evidence',
];

export const leadPhraseReasonLabels: Record<LeadPhraseReasonCode, string> = {
  'voice-identity': '主唱归属',
  octave: '八度',
  'unstable-target': '音高游移',
  reattack: '同音再起音',
  timing: '起止时值',
  'insufficient-evidence': '声学证据不足',
};

const EPSILON = 1e-6;

export function validateLeadPhraseReview(value: unknown, maxBeat = Infinity): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['主唱乐句核对数据无效。'];
  const review = value as LeadPhraseReview;
  if (review.version !== LEAD_PHRASE_REVIEW_VERSION) return ['不支持此主唱乐句核对版本。'];
  if (typeof review.partId !== 'string' || !review.partId || review.partId.length > 200)
    return ['主唱乐句核对声部编号无效。'];
  const coverage = review.coverage;
  if (
    !coverage ||
    typeof coverage !== 'object' ||
    !Number.isSafeInteger(coverage.inspectedNotes) ||
    !Number.isSafeInteger(coverage.totalNotes) ||
    coverage.inspectedNotes < 0 ||
    coverage.totalNotes < 0 ||
    coverage.inspectedNotes > coverage.totalNotes ||
    coverage.totalNotes > 100_000
  )
    return ['主唱乐句核对覆盖范围无效。'];
  if (!Array.isArray(review.phrases) || review.phrases.length > 2000)
    return ['主唱乐句核对列表无效。'];
  const ids = new Set<string>();
  for (const phrase of review.phrases) {
    if (!phrase || typeof phrase !== 'object' || Array.isArray(phrase))
      return ['主唱乐句条目无效。'];
    if (typeof phrase.id !== 'string' || !phrase.id || phrase.id.length > 200 || ids.has(phrase.id))
      return ['主唱乐句编号缺失或重复。'];
    ids.add(phrase.id);
    if (
      !Number.isFinite(phrase.startBeat) ||
      !Number.isFinite(phrase.endBeat) ||
      phrase.startBeat < 0 ||
      phrase.endBeat <= phrase.startBeat ||
      phrase.endBeat > maxBeat + 0.005 ||
      !Number.isFinite(phrase.startSeconds) ||
      !Number.isFinite(phrase.endSeconds) ||
      phrase.startSeconds < 0 ||
      phrase.endSeconds <= phrase.startSeconds ||
      phrase.endSeconds > 86400
    )
      return ['主唱乐句时间区间无效。'];
    if (
      !Array.isArray(phrase.reasonCodes) ||
      phrase.reasonCodes.length === 0 ||
      phrase.reasonCodes.length > 16 ||
      phrase.reasonCodes.some((code) => !LEAD_PHRASE_REASONS.includes(code))
    )
      return ['主唱乐句原因标签无效。'];
    if (
      !Array.isArray(phrase.evidence) ||
      phrase.evidence.length > 32 ||
      phrase.evidence.some((line) => typeof line !== 'string' || line.length > 2000)
    )
      return ['主唱乐句证据说明无效。'];
  }
  return [];
}

export function leadPhraseReviewOf(source: ScoreProject): LeadPhraseReview | undefined {
  const review = source.source.analysis?.leadPhraseReview;
  if (!review || !source.parts.some(p=>p.id===review.partId) || validateLeadPhraseReview(review, source.measures * beatsPerBar(source)).length)
    return undefined;
  return review;
}

/** Diagnostics have already been ranked and grouped by the backend; the UI must not invent a new score. */
export function selectLeadPhraseCards(source: ScoreProject) {
  const review = leadPhraseReviewOf(source);
  if (!review) return [];
  const bar = beatsPerBar(source);
  return review.phrases.slice(0, MAX_LEAD_PHRASE_CARDS).map(phrase => ({ ...phrase,
    startBar: 1 + Math.floor(phrase.startBeat / bar), endBar: Math.max(1, Math.ceil((phrase.endBeat - EPSILON) / bar)),
  }));
}

/** Only a verified isolated lead stem counts; never fall back to the full vocal stem (`part.stemUrl`). */
export function isolatedLeadAudioUrl(source: ScoreProject): string | undefined {
  const value = source.source.analysis?.quality?.leadAudioUrl;
  if (typeof value !== 'string') return undefined;
  if (
    /^\/api\/audio\/[a-f0-9]{32}\/stem-lead\.wav$/.test(value) ||
    /^local:bundle-[a-z0-9-]+$/i.test(value) ||
    value.startsWith('blob:')
  ) {
    return value;
  }
  return undefined;
}

export function originalPhraseAudioUrl(source: ScoreProject): string | undefined {
  const url = source.originalAudio?.url;
  if (!url || typeof url !== 'string') return undefined;
  if (/^\/api\/audio\/[a-f0-9]{32}\/original\.wav$/.test(url) || url.startsWith('local:') || url.startsWith('blob:')) return url;
  return undefined;
}

export function recordingBeatRange(
  source: ScoreProject,
  phrase: Pick<LeadPhraseReviewItem, 'startBeat' | 'endBeat' | 'startSeconds' | 'endSeconds'>,
): { startBeat: number; endBeat: number; startSeconds: number; endSeconds: number } {
  const audio = source.originalAudio;
  const tempo = audio?.tempo ?? source.tempo;
  const offset = audio?.offsetSeconds ?? source.source.analysis?.rhythm?.offsetSeconds ?? 0;
  // `phrase.startSeconds` / `endSeconds` are on the source recording timeline; convert with the same
  // offsetSeconds + beat * 60 / sourceTempo inverse that PlaybackEngine uses for `currentTime`.
  const startSeconds = Number.isFinite(phrase.startSeconds)
    ? Math.max(0, phrase.startSeconds)
    : Math.max(0, offset + (phrase.startBeat * 60) / tempo);
  const endSeconds = Number.isFinite(phrase.endSeconds)
    ? Math.max(startSeconds + 0.05, phrase.endSeconds)
    : Math.max(startSeconds + 0.05, offset + (phrase.endBeat * 60) / tempo);
  const startBeat = Math.max(0, ((startSeconds - offset) * tempo) / 60);
  const endBeat = Math.max(startBeat + 0.05, ((endSeconds - offset) * tempo) / 60);
  return { startBeat, endBeat, startSeconds, endSeconds };
}
