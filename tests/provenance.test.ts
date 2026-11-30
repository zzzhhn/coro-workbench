import { describe, expect, it } from 'vitest';
import { arrangeForVoices } from '../src/lib/arrange';
import { createDemoProject, createBlankProject } from '../src/lib/demo';
import { pipelineStatus } from '../src/lib/provenance';

describe('transcription provenance', () => {
  it('flags legacy audio transcriptions and accepts current ones', () => {
    const project = createBlankProject();
    expect(pipelineStatus(project).kind).toBe('not-transcription');
    project.source = { kind: 'audio', warnings: [], engine: 'Demucs 4.0.1 / htdemucs_6s + Basic Pitch 0.4.0 (ONNX)',
      analysis: { transforms: [], quality: { decoderProfile: 'acoustic' } } };
    expect(pipelineStatus(project)).toEqual({ kind: 'legacy', reason: 'Basic Pitch 分轨转写' });
    project.source.engine = 'YourMT3+ YPTF.MoE+Multi noPS (local CPU, experimental) + Demucs / GAME Medium 8 steps';
    project.source.analysis!.quality = { decoderProfile: 'game' };
    expect(pipelineStatus(project)).toEqual({ kind: 'unknown' });
    project.source.pipeline = { generation: 'v4' };
    expect(pipelineStatus(project)).toEqual({ kind: 'legacy', reason: '流水线 v4' });
    for (const generation of ['v6', 'experimental']) {
      project.source.pipeline = { generation };
      expect(pipelineStatus(project)).toEqual({ kind: 'unknown' });
    }
    project.source.pipeline = { generation: 'v5', revision: 'abc123' };
    expect(pipelineStatus(project)).toEqual({ kind: 'current', revision: 'abc123' });
  });
  it('keeps transcription provenance on the source when the arrangement inherits audio metadata', () => {
    const source = createDemoProject();
    source.source = { kind: 'audio', engine: 'Basic Pitch', warnings: [] };
    const arrangement = arrangeForVoices(source, { preset: 'solo-satb', style: 'pop',
      difficulty: 'medium', transpose: 0, percussion: false });
    expect(pipelineStatus(source).kind).toBe('legacy');
    expect(pipelineStatus(arrangement).kind).toBe('not-transcription');
  });
});
