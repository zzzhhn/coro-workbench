import { describe, expect, it } from 'vitest';
import { writeSectionParts } from '../src/lib/sectionParts';
import { ensembleCues } from '../src/lib/ensembleCues';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import type { ChoirVoice, NoteEvent } from '../src/lib/types';
import { recording } from './fixtures/vocalRecording';

function held(tempo = 98) {
  const source = recording(tempo);
  const { project } = generateRecommendedVersion(
    source,
    recommendDraft(source, source.parts[0], { ...smallChoir, Solo: 2, S: 2, A: 2 }),
  );
  let id = 0;
  const n = (start: number, midi: number, duration: number): NoteEvent => ({
    id: 'event-' + id++,
    start,
    midi,
    duration,
    velocity: 0.7,
    origin: 'transcribed',
  });
  const [upper, lower] = project.parts.filter((p) => p.role === 'lead');
  for (const p of project.parts) p.notes = [];
  upper.notes = [n(0, 65, 1), n(1, 72, 6), n(7, 69, 0.5)];
  lower.notes = [{ ...n(1, 60, 6), vocalTask: 'countervoice' }];
  project.chords = [
    { start: 0, duration: 3, symbol: 'C', pitches: [48, 52, 55] },
    { start: 3, duration: 2, symbol: 'Am7', pitches: [45, 48, 52, 55] },
    { start: 5, duration: 3, symbol: 'F', pitches: [41, 45, 48] },
  ];
  const reserved: Record<ChoirVoice, NoteEvent[]> = { S: [], A: [], T: [], B: [] };
  const ranges: Record<ChoirVoice, { range: [number, number] }> = {
    S: { range: [62, 74] },
    A: { range: [53, 68] },
    T: { range: [48, 64] },
    B: { range: [40, 60] },
  };
  const run = (v: 'S' | 'A' = 'S') => {
    const old = structuredClone(project.parts);
    writeSectionParts(source, project, [v], ranges, reserved);
    expect(project.parts).toEqual(old);
    return reserved[v].filter((e) => e.vocalTask === (v === 'S' ? 'upper-answer' : 'inner-pulse'));
  };
  return { n, project, upper, lower, reserved, ranges, source, run };
}

describe('vocal space within a handoff', () => {
  it.each([86, 119])('fits a recorded answer between adjacent vowels before crossing a desk at %i', tempo => {
    const { project, ranges, n, source } = held(tempo);
    const [, guide] = source.parts;
    const [layer] = source.source.analysis!.independentVocals!.phrases;
    guide.notes[0].midi = layer.backingAnchors[0].midi = layer.notes[0].midi = 63;
    source.source.analysis!.independentVocals!.phrases = [layer];
    project.parts = project.parts.filter(v => !['voice-a2', 'voice-s2'].includes(v.id));
    project.parts.find(v => v.id === 'voice-a')!.notes = [n(0, 58, 3)];
    project.parts.find(v => v.id === 'voice-s')!.notes = [n(0, 70, 3)];
    const before = structuredClone(project.parts);
    const out = ensembleCues(source, project, ranges);
    const reply = out.S.find(q => q.sourceRef === guide.notes[0].id);
    expect(reply).toMatchObject({ midi: 63, start: .5, duration: 1.5, vocalTask: 'recorded-harmony' });
    expect(out.A.some(q => q.sourceRef === guide.notes[0].id)).toBe(false);
    expect(project.parts).toEqual(before);
  });

  it.each([72, 105, 134])('lets S2 follow the harmony between held syllables at %d bpm', (tempo) => {
    const { project, run } = held(tempo);
    const answer = run();
    expect(answer.length).toBeGreaterThanOrEqual(2);
    expect(new Set(answer.map((n) => n.midi)).size).toBeGreaterThan(1);
    for (const [i, n] of answer.entries()) {
      expect(n.origin).toBe('arranged');
      expect(n.sourceRef).toBeUndefined();
      expect(n.start).toBeGreaterThan(1);
      expect(n.start + n.duration).toBeLessThan(7);
      expect(n.midi! % 12).not.toBe(0);
      expect(n.midi!).toBeLessThan(72);
      if (i) expect(Math.abs(n.midi! - answer[i - 1].midi!)).toBeLessThanOrEqual(5);
      expect(
        project.chords.some(
          (c) =>
            c.start <= n.start &&
            c.start + c.duration >= n.start + n.duration &&
            c.pitches.some((m) => (n.midi! - m) % 12 === 0),
        ),
      ).toBe(true);
    }
  });
  it('keeps an internal barline out of the answer and obeys the actual harmony in compound time', () => {
    const { project, run } = held(92);
    project.timeSignature = [6, 8];
    project.chords.splice(
      1,
      1,
      { start: 3, duration: 1, symbol: 'Am7', pitches: [45, 48, 52, 55] },
      { start: 4, duration: 1, symbol: 'C6', pitches: [72, 64, 67, 69] },
    );
    const line = run();
    expect(line.map((n) => n.start)).toEqual([3, 5]);
    expect(line[0].duration).toBe(2);
  });
  it('will not use a high descant to work around the available range', () => {
    const { ranges, run } = held();
    ranges.S.range = [72, 81];
    expect(run()).toEqual([]);
  });
  it.each([
    'silent pad',
    'two words',
    'speech',
    'slur',
    'unverified harmony',
    'unison',
    'occupied',
    'range',
    'no change',
  ] as const)('leaves claimed or ambiguous space alone (%s)', (barrier) => {
    const { n, project, upper, lower, reserved, ranges, run } = held();
    if (barrier === 'silent pad') lower.notes[0].velocity = 0;
    if (barrier === 'two words')
      lower.notes = [
        { ...n(1, 60, 3), vocalTask: 'countervoice' },
        { ...n(4, 60, 3), vocalTask: 'countervoice' },
      ];
    if (barrier === 'speech') lower.notes[0].vocalDelivery = 'spoken';
    if (barrier === 'slur') upper.notes[1].slurTo = upper.notes[2].id;
    if (barrier === 'unverified harmony') project.chords[1].pitches = [];
    if (barrier === 'unison') lower.notes[0].midi = 72;
    if (barrier === 'occupied') reserved.S = [{ ...n(4, 67, 1), vocalTask: 'recorded-harmony' }];
    if (barrier === 'range') ranges.S.range = [72, 72];
    if (barrier === 'no change') project.chords.forEach((c) => (c.pitches = [48, 52, 55]));
    expect(run()).toEqual([]);
  });
  it('recognizes the next singer even if the combined line never takes a breath', () => {
    const { source, project, n, upper, lower, run } = held();
    const bass = source.parts.find((v) => v.role === 'bass')!;
    project.arrangement!.options.bassPartId = bass.id;
    delete project.arrangement!.options.vpSourceId;
    project.chords = [{ start: 0, duration: 16, symbol: 'C', pitches: [48, 52, 55] }];
    bass.notes = [n(0.5, 36, 0.5), n(1.5, 43, 0.5), n(8.5, 36, 0.5), n(9.5, 43, 0.5)];
    upper.notes = [n(0, 72, 2), n(2, 72, 4), n(6, 72, 2)];
    lower.notes = [n(8, 60, 2), n(10, 60, 4), n(14, 60, 2)];
    const attacks = run('A').map((n) => n.start);
    expect(attacks).toEqual([0.5, 1.5, 8.5, 9.5]);
  });
});
