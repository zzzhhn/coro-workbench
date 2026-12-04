import { describe, expect, it } from 'vitest';
import { leadPreviewExcerpt } from '../src/components/ArrangeDialog';
import { sampleRequests } from '../src/lib/audio';
import { createBlankProject } from '../src/lib/demo';
import { validateProject } from '../src/lib/music';
import type { ScorePart } from '../src/lib/types';

describe('source lead preview', () => {
  it('skips a long intro and plays the selected source part with its timing and timbre', () => {
    const source = createBlankProject();
    source.tempo = 120;
    source.measures = 40;
    const chosen: ScorePart = {
      ...source.parts[0],
      id: 'horn',
      program: 60,
      instrument: 'French horn',
      role: 'instrument',
      muted: true,
      notes: [
        { id: 'intro-rest', midi: null, start: 0, duration: 64, velocity: 0, dynamic: 'p' },
        { id: 'silent', midi: 55, start: 32, duration: 1, velocity: 0 },
        { id: 'phrase-2', midi: 67, start: 65.25, duration: 0.5, velocity: 0.8 },
        { id: 'phrase-1', midi: 65, start: 64, duration: 1, velocity: 0.8 },
        { id: 'later', midi: 69, start: 92, duration: 2, velocity: 0.8 },
      ],
    };
    source.parts.push(chosen);
    const original = structuredClone(source);
    const preview = leadPreviewExcerpt(source, chosen)!;

    expect(preview.project.parts.map((part) => part.id)).toEqual(['horn']);
    expect(preview.project.parts[0]).toMatchObject({ muted: false, program: 60, instrument: 'French horn' });
    expect(preview.project.parts[0].notes.map(({ start, duration, dynamic }) => [start, duration, dynamic]))
      .toEqual([[1.25, 0.5, 'p'], [0, 1, 'p']]);
    expect(sampleRequests(preview.project)).toEqual([['french_horn', 65], ['french_horn', 67]]);
    expect(preview.project.tempo).toBe(120);
    expect(preview.stopBeat).toBe(2.25);
    expect(validateProject(preview.project)).toEqual([]);
    expect(source).toEqual(original);
  });

  it('caps a sustained excerpt and skips a part with no sounding pitches', () => {
    const source = createBlankProject();
    source.tempo = 120;
    source.measures = 40;
    const part = {
      ...source.parts[0],
      notes: [{ id: 'sustain', midi: 60, start: 40, duration: 64, velocity: 0.7 }],
    };
    const preview = leadPreviewExcerpt(source, part)!;
    expect(preview.project.parts[0].notes[0]).toMatchObject({ start: 0, duration: 20 });
    expect(preview.stopBeat).toBe(20.5);
    expect(leadPreviewExcerpt(source, { ...part, notes: [] })).toBeUndefined();
  });
});
