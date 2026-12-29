import { describe, expect, it } from 'vitest';
import { guidedRecording } from '../scripts/guidedRecording';
import { validateProject } from '../src/lib/music';
import { recording } from './fixtures/vocalRecording';

function twoSources() {
  const audio = recording();
  const lead = audio.parts[0];
  for (const [i, n] of lead.notes.entries()) {
    delete n.lyric;
    n.midi = 54 + ((i * 7 + Math.floor(i / 4)) % 13);
  }
  const score = structuredClone(audio);
  score.source = { kind: 'musicxml', warnings: [] };
  const paper = score.parts[0];
  score.parts = [paper];
  paper.notes = paper.notes.slice(3, -3).map((n) => ({ ...n, start: n.start - 4, midi: n.midi! + 12 }));
  paper.notes[0].lyric = 'lo';
  lead.notes.at(-1)!.vocalDelivery = 'spoken';
  return { audio, score, part: paper.id };
}

describe('Opt-in alignment of an unarranged singing staff to a recording', () => {
  it('chooses a unique bar alignment and one global octave, with explicit provenance', () => {
    const { audio, score, part } = twoSources();
    const line = score.parts[0].notes;
    line[1].midi!++;
    line[1].slurTo = line[2].id;
    line.push({ ...line[1], midi: line[1].midi! - 7, id: 'harmony', slurTo: undefined });
    const before = structuredClone({ audio, score });
    const { draft, report } = guidedRecording(audio, score, part);
    expect(report).toMatchObject({ offsetBeats: 4, semitones: -12, matched: 29, proposed: 30, kept: 6 });
    expect(draft.id).not.toBe(audio.id);
    expect(draft.source.analysis!.quality!.scoreGuided).toBe(true);
    expect(draft.source.reviewPending).toBe(true);
    expect(draft.source.pipeline).toBeUndefined();
    expect(draft.source.warnings[0]).toContain('原谱辅助');
    const n = draft.parts[0].notes;
    expect(n[3].lyric).toBe('lo');
    expect(n[4].midi).toBe(line[1].midi! - 12);
    expect(n[4].slurTo).toBe(n[5].id);
    expect(n.slice(-3)).toEqual(audio.parts[0].notes.slice(-3));
    expect(n.slice(0, 3)).toEqual(audio.parts[0].notes.slice(0, 3));
    expect(draft.parts.slice(1)).toEqual(audio.parts.slice(1));
    expect(draft.chords).toEqual(audio.chords);
    expect(validateProject(draft)).toEqual([]);
    expect({ audio, score }).toEqual(before);
    expect(() => guidedRecording(draft, score, part)).toThrow(/未经谱面辅助/);
  });

  it('refuses a repeated passage with equally good offsets', () => {
    const { audio, score, part } = twoSources();
    for (const n of [...audio.parts[0].notes, ...score.parts[0].notes]) n.midi = 62;
    expect(() => guidedRecording(audio, score, part)).toThrow(/唯一对齐/);
  });

  it('rejects a shortened score that would erase a sung phrase', () => {
    const { audio, score, part } = twoSources();
    score.parts[0].notes.splice(12, 3);
    expect(() => guidedRecording(audio, score, part)).toThrow(/休止处/);
  });

  it('does not count multiple score attacks against one recording attack', () => {
    const { audio, score, part } = twoSources();
    const line = score.parts[0].notes;
    const n = line[0];
    n.duration = 0.25;
    line.splice(1, 0, { ...n, id: 'second', start: n.start + 0.25 });
    expect(guidedRecording(audio, score, part).report).toMatchObject({ proposed: 31, matched: 30 });
  });

  it.each([
    'manual',
    'spoken',
    'linked',
    'arranged',
    'tempo',
    'drum',
    'double',
    'meter',
    'articulation',
    'paperSpoken',
    'held',
    'collision',
  ])('protects both inputs on an unsafe %s request', (reason) => {
    const { audio, score, part } = twoSources();
    const lead = audio.parts[0];
    if (reason === 'manual') lead.notes[10].origin = 'manual';
    if (reason === 'articulation') lead.notes[10].fermata = true;
    if (reason === 'paperSpoken') score.parts[0].notes[0].vocalDelivery = 'spoken';
    if (reason === 'held') lead.notes[2].duration = lead.notes[3].start - lead.notes[2].start + 0.25;
    if (reason === 'collision') {
      lead.notes[0].id = 'guide-1';
      score.parts[0].notes[1].midi!++;
    }
    if (reason === 'spoken') lead.notes[10].vocalDelivery = 'spoken';
    if (reason === 'linked') lead.notes[2].slurTo = lead.notes[3].id;
    if (reason === 'arranged') score.parts[0].notes[0].origin = 'arranged';
    if (reason === 'tempo') score.tempo += 10;
    if (reason === 'drum') score.parts[0].role = 'percussion';
    if (reason === 'double') audio.parts[1].role = 'lead';
    if (reason === 'meter') score.timeSignature = [2, 2];
    const before = structuredClone({ audio, score });
    expect(() => guidedRecording(audio, score, part)).toThrow();
    expect({ audio, score }).toEqual(before);
  });
});
