import type { ScoreProject } from './types';

export const CURRENT_PIPELINE_GENERATION = 'v5';

export type PipelineStatus =
  | { kind: 'not-transcription' }
  | { kind: 'unknown' }
  | { kind: 'current'; revision?: string | null }
  | { kind: 'legacy'; reason: string };

export function generationStatus(generation?: string | null): 'current' | 'legacy' | 'unknown' {
  if (generation === CURRENT_PIPELINE_GENERATION) return 'current';
  const number = /^v(\d+)$/.exec(generation ?? '');
  return number && Number(number[1]) < Number(CURRENT_PIPELINE_GENERATION.slice(1)) ? 'legacy' : 'unknown';
}

const LEGACY_ENGINES: Array<[RegExp, string]> = [
  [/Basic Pitch/i, 'Basic Pitch 分轨转写'],
  [/rosvot/i, 'ROSVOT 主唱'],
];

/** Which pipeline produced an audio transcription. Arrangements and imported
 * scores are not transcriptions and are never flagged. */
export function pipelineStatus(project: ScoreProject): PipelineStatus {
  if (project.arrangement || project.source.kind !== 'audio') return { kind: 'not-transcription' };
  const stamp = project.source.pipeline;
  if (stamp?.generation === CURRENT_PIPELINE_GENERATION) return { kind: 'current', revision: stamp.revision };
  if (stamp?.generation) return generationStatus(stamp.generation) === 'legacy'
    ? { kind: 'legacy', reason: `流水线 ${stamp.generation}` }
    : { kind: 'unknown' };
  const engine = project.source.engine ?? '';
  const decoder = String(project.source.analysis?.quality?.decoderProfile ?? '');
  const label = LEGACY_ENGINES.find(([pattern]) => pattern.test(engine) || pattern.test(decoder))?.[1];
  return label ? { kind: 'legacy', reason: label } : { kind: 'unknown' };
}
