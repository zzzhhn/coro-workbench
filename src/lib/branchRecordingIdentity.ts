import type { BranchScoreReview, ScoreProject } from './types';

type Stems = NonNullable<Extract<BranchScoreReview, { status: 'ready' }>['stemSha256']>;
const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

/** Undefined means a legacy score, not a verified pair. An explicitly broken binding must not fall back. */
export function branchRecordingIdentity(source: ScoreProject): Stems | undefined {
  const data = source.source.analysis?.branchScoreReview;
  if (data?.status !== 'ready' || data.stemSha256 === undefined) return;
  const stems = data.stemSha256;
  const model = source.source.analysis?.game?.inference as { sourceSha256?: unknown } | undefined;
  if (
    !stems ||
    !digest(stems.vocals) ||
    !digest(stems.lead) ||
    !digest(stems.backing) ||
    model?.sourceSha256 !== stems.vocals
  )
    throw Error('分轨录音指纹与本次总人声不符。');
  // Identical (e.g. silent) outputs are not evidence of two different singers, but have identical audio bytes.
  return stems;
}

export function checkBundledBranchAudio(
  source: ScoreProject,
  fingerprint: (reference: string) => string | undefined,
) {
  const id = branchRecordingIdentity(source);
  if (!id) return;
  const a = source.source.analysis,
    q = a?.quality;
  const refs: [unknown, string][] = [
    [q?.leadAudioUrl, id.lead],
    [q?.backingAudioUrl, id.backing],
    [source.parts.find((p) => p.id === 'game-vocals')?.stemUrl, id.vocals],
    [source.parts.find((p) => p.id === 'harmony-backing')?.stemUrl, id.backing],
  ];
  for (const [ref, expected] of refs) {
    if (ref !== undefined && (typeof ref !== 'string' || fingerprint(ref) !== expected))
      throw Error('分轨录音指纹与识谱时的声源不符，未使用错配的文件。');
  }
}
