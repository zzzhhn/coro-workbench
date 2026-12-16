import { describe, expect, it } from 'vitest';
import { arrangeForVoices, recommendLeadPart } from '../src/lib/arrange';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { createBlankProject } from '../src/lib/demo';
import { leadNotesForPolicy, leadOwnershipForPart, markRejectedLeadRange } from '../src/lib/leadOwnership';
import { validateProject } from '../src/lib/music';
import type { ArrangementOptions, NoteEvent, ScorePart } from '../src/lib/types';

const options: ArrangementOptions = {
  preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: false, transpose: 0,
};

function note(id: string, start: number, duration: number, midi: number): NoteEvent {
  return { id, start, duration, midi, velocity: .8, origin: 'transcribed' };
}

function fixture() {
  const project = createBlankProject();
  const part = (id: string, role: ScorePart['role'], notes: NoteEvent[]): ScorePart =>
    ({ ...project.parts[0], id, name: id, role, roleSource: 'model', notes });
  project.source.kind = 'audio';
  project.source.analysis = {
    transforms: [],
    leadOwnership: { version: 'lead-ownership-1', partId: 'game-vocals', intervals: [
      { startBeat: 2, endBeat: 5, reason: 'backing-dominant', noteIds: ['uncertain-1', 'uncertain-2'] },
      { startBeat: 6, endBeat: 7, reason: 'competing-voices', noteIds: ['uncertain-3'] },
    ] },
  };
  project.parts = [
    part('game-vocals', 'lead', [
      { ...note('keep-1', 0, 2, 67), tieTo: 'uncertain-1', slurTo: 'uncertain-1', lyric: 'Oh' },
      note('uncertain-1', 2, 1, 67),
      note('keep-inside-range', 3, 1, 64),
      note('uncertain-2', 4, 1, 69),
      note('uncertain-3', 6, 1, 71),
      { ...note('keep-2', 8, 2, 65), confidence: .19, lyric: 'ah' },
    ]),
    part('legacy-vocals', 'lead', Array.from({ length: project.measures },
      (_, i) => note(`legacy-${i}`, i * 4, 4, 72))),
    part('backing', 'harmony', [note('backing-1', 2, 1, 67), note('backing-2', 6, 1, 71)]),
    part('piano', 'instrument', Array.from({ length: project.measures }, (_, i) =>
      [60, 64, 67].map(midi => note(`piano-${i}-${midi}`, i * 4, 4, midi))).flat()),
    part('bass', 'bass', Array.from({ length: project.measures },
      (_, i) => note(`bass-${i}`, i * 4, 4, 48))),
  ];
  project.chords = Array.from({ length: project.measures },
    (_, i) => ({ symbol: 'C', pitches: [48, 60, 64, 67], start: i * 4, duration: 4 }));
  return project;
}

const leadNotes = (project: ReturnType<typeof fixture>) =>
  project.parts.find(p => p.role === 'lead')!.notes.filter(n => n.midi !== null && n.velocity > 0);
const rhythm = (project: ReturnType<typeof fixture>) => leadNotes(project).map(n => [n.start, n.duration]);

describe('automatic lead ownership', () => {
  it('withholds checked separator conflicts by default without making a listener decision', () => {
    const source = fixture(), evidence = source.source.analysis!.leadOwnership!;
    evidence.intervals = [{ reason: 'separator-disagreement', startBeat: 4, endBeat: 5, noteIds: ['uncertain-2'] },
      { reason: 'listener-rejected', firstBar: 2, lastBar: 2, startBeat: 6, endBeat: 7, noteIds: ['uncertain-3'] }];
    expect(validateProject(source)).toEqual([]);
    const strict = arrangeForVoices(source, { ...options, leadPartId: 'game-vocals' });
    const trial = arrangeForVoices(source, { ...options, leadPartId: 'game-vocals', leadOwnershipPolicy: 'include-unverified' });
    expect(rhythm(strict)).not.toContainEqual([4, 1]);
    expect(rhythm(trial)).toContainEqual([4, 1]);
    expect(rhythm(trial)).not.toContainEqual([6, 1]);
    expect(strict.arrangement!.report.warnings.join('')).toContain('分离器');
    expect(source.parts[0].notes).toHaveLength(6);
  });
  it.each([undefined, 'v2', 'lyrical', 'groove', 'jazz-ballad', 'source-chant', 'open-chant'] as const)(
    'protects audio melody in the %s arrangement path', (engine) => {
      const source = fixture();
      const before = structuredClone(source);
      expect(recommendLeadPart(source)?.id).toBe('game-vocals');
      const draft = arrangeForVoices(source, {
        ...options, engine, accompanimentIds: ['piano', 'bass'], bassPartId: 'bass',
      });
      expect(draft.arrangement?.options.leadPartId).toBe('game-vocals');
      expect(rhythm(draft)).toEqual([[0, 2], [3, 1], [8, 2]]);
      expect(leadNotes(draft).map(n => [n.midi, n.lyric])).toEqual([[67, 'Oh'], [64, undefined], [65, 'ah']]);
      expect(leadNotes(draft)[0]).not.toHaveProperty('tieTo');
      expect(leadNotes(draft)[0]).not.toHaveProperty('slurTo');
      expect(draft.arrangement?.report.warnings.some(w => w.includes('主唱归属'))).toBe(true);
      expect(source).toEqual(before);
    },
  );

  it.each(['satb', 'ssaa', 'ttbb'] as const)('leaves the main line unassigned in legacy %s', (preset) => {
    const source = fixture();
    const draft = generateArrangementVersion(source, { ...options, preset }).project;
    const notes = leadNotes(draft);
    expect(notes.some(n => n.start < 3 && n.start + n.duration > 2)).toBe(false);
    expect(notes.some(n => n.start < 5 && n.start + n.duration > 4)).toBe(false);
    expect(notes.some(n => n.start < 7 && n.start + n.duration > 6)).toBe(false);
    expect(notes.some(n => n.start === 3)).toBe(true);
  });

  it('verifies only the eligible notes when it compares first-draft engines', () => {
    const source = fixture();
    const draft = generateRecommendedVersion(source, {
      ...options, policy: 'local-1', upperMelody: true,
    }).project;
    expect(draft.arrangement?.decision?.considered).toBeGreaterThan(0);
    expect(rhythm(draft)).toEqual([[0, 2], [3, 1], [8, 2]]);
  });

  it('leaves previously accepted notes in the locked measures and discards unresolved notes elsewhere', () => {
    const source = fixture();
    const settings = { ...options, leadPartId: 'game-vocals', policy: 'local-1' as const };
    const before = generateArrangementVersion(source, {
      ...settings, leadOwnershipPolicy: 'include-unverified',
    }).project;
    before.arrangement!.locks = [{ first: 1, last: 1 }];
    const old = structuredClone(before);
    const draft = generateRecommendedVersion(source, settings, before).project;
    expect(rhythm(draft)).toEqual([[0, 2], [2, 1], [3, 1], [8, 2]]);
    expect(draft.arrangement?.locks).toEqual([{ first: 1, last: 1 }]);
    expect(draft.arrangement?.report.warnings.some(w => w.includes('锁定段落'))).toBe(true);
    expect(before).toEqual(old);
  });

  it('verifies an accepted Solo sustain crossing a lock boundary without losing the next eligible release', () => {
    const source = fixture();
    const settings = { ...options, leadPartId: 'game-vocals', policy: 'local-1' as const };
    const current = generateArrangementVersion(source, settings).project;
    current.arrangement!.locks = [{ first: 1, last: 1 }];
    leadNotes(current)[1].duration = 6;
    const draft = generateRecommendedVersion(source, settings, current).project;
    expect(rhythm(draft)).toEqual([[0, 2], [3, 6], [9, 1]]);
  });

  it('refuses generation with no eligible audio lead instead of choosing legacy or backing', () => {
    const source = fixture();
    source.parts[0].notes = source.parts[0].notes.filter(n => n.id.startsWith('uncertain-'));
    expect(() => arrangeForVoices(source, options)).toThrow(/主唱归属/);
    expect(() => generateRecommendedVersion(source, { ...options, policy: 'local-1' })).toThrow(/主唱归属/);
    expect(() => generateArrangementVersion(source, {
      ...options, preset: 'satb', leadPartId: 'game-vocals',
    })).toThrow(/主唱归属/);
    source.parts.shift();
    expect(() => arrangeForVoices(source, options)).toThrow(/主唱归属/);
  });

  it('honors source note edits, explicit alternate parts, and the explicit opt-in', () => {
    const source = fixture();
    source.parts[0].notes.find(n => n.id === 'uncertain-2')!.origin = 'manual';
    const settings = { ...options, leadPartId: 'game-vocals' };
    expect(rhythm(generateArrangementVersion(source, settings).project)).toEqual([[0, 2], [3, 1], [4, 1], [8, 2]]);
    const override = generateArrangementVersion(source, {
      ...settings, leadOwnershipPolicy: 'include-unverified',
    }).project;
    expect(rhythm(override)).toEqual([[0, 2], [2, 1], [3, 1], [4, 1], [6, 1], [8, 2]]);
    expect(override.arrangement?.options.leadOwnershipPolicy).toBe('include-unverified');
    expect(rhythm(generateArrangementVersion(source, {
      ...settings, leadPartId: 'backing',
    }).project)).toEqual([[2, 1], [6, 1]]);
    Object.assign(source.parts[1], { roleSource: 'manual' });
    expect(recommendLeadPart(source)?.id).toBe('legacy-vocals');
    expect(arrangeForVoices(source, options).arrangement?.options.leadPartId).toBe('legacy-vocals');
  });

  it('tracks the note IDs across timeline edits and reports the effective source range', () => {
    const source = fixture();
    const disputed = source.parts[0].notes.find(n => n.id === 'uncertain-3')!;
    disputed.start = 7;
    const evidence = source.source.analysis!.leadOwnership!;
    const ownership = leadOwnershipForPart(source, 'game-vocals')!;
    expect(ownership.intervals[1]).toMatchObject({ startBeat: 7, endBeat: 8, noteIds: [disputed.id] });
    expect(ownership.noteIds.has(disputed.id)).toBe(true);
    expect(ownership.eligibleNotes).not.toContain(disputed);
    expect(leadOwnershipForPart(source, 'backing')).toBeUndefined();
    const draft = generateArrangementVersion(source, options).project;
    expect(draft.arrangement?.report.leadOwnership).toMatchObject({
      version: 'lead-ownership-1', partId: 'game-vocals', policy: 'omit-unverified', intervals: ownership.intervals,
    });
    expect(evidence.intervals[1]).toMatchObject({ startBeat: 6, endBeat: 7 });
  });

  it('keeps unresolved notes on the source timeline when evaluating intro and ending cuts', () => {
    const source = fixture();
    source.parts[0].notes = source.parts[0].notes.filter(n => n.id !== 'keep-1' && n.id !== 'keep-inside-range');
    expect(() => generateArrangementVersion(source, { ...options, trimIntroBars: 1 })).toThrow(/主唱归属/);
    source.parts[0].notes = [note('manual', 0, 1, 67), ...source.parts[0].notes.filter(n => n.id !== 'keep-2')];
    expect(() => arrangeForVoices(source, { ...options, engine: 'groove', grooveEndBar: 1 })).toThrow(/主唱归属/);
  });

  it('ignores audio ownership data on other source kinds and leaves historical audio behavior intact', () => {
    const source = fixture();
    const settings = { ...options, leadPartId: 'game-vocals' };
    const raw = rhythm(source);
    source.source.kind = 'musicxml';
    expect(rhythm(arrangeForVoices(source, settings))).toEqual(raw);
    source.source.kind = 'audio';
    delete source.source.analysis!.leadOwnership;
    expect(rhythm(arrangeForVoices(source, settings))).toEqual(raw);
  });

  it('rejects malformed ownership metadata and saved overrides', () => {
    const source = fixture();
    const draft = generateArrangementVersion(source, options).project;
    Object.assign(draft.arrangement!.options, { leadOwnershipPolicy: 'unsafe' });
    expect(validateProject(draft)).toContain('编配选项无效。');
    source.source.analysis!.leadOwnership!.intervals[0].endBeat = 2;
    expect(validateProject(source).join('')).toContain('主唱归属');
  });

  it('records the exact source bars and raw sounding note IDs for an explicit rejection', () => {
    const source = fixture();
    const before = structuredClone(source);
    const next = structuredClone(markRejectedLeadRange(source, 2, 2));
    expect(source).toEqual(before);
    expect(next.id).toBe(source.id);
    expect(next.parts).toEqual(source.parts);
    expect(next.source.analysis?.leadOwnership?.intervals).toEqual([
      ...before.source.analysis!.leadOwnership!.intervals,
      { reason: 'listener-rejected', firstBar: 2, lastBar: 2, startBeat: 4, endBeat: 8,
        noteIds: ['uncertain-2', 'uncertain-3'] },
    ]);
    expect(markRejectedLeadRange(next, 2, 2).source.analysis?.leadOwnership)
      .toEqual(next.source.analysis?.leadOwnership);
    expect(validateProject(JSON.parse(JSON.stringify(next)))).toEqual([]);
  });

  it('generates and verifies with all rejected notes excluded under the review-only override', () => {
    const source = markRejectedLeadRange(fixture(), 2, 2);
    const settings = { ...options, leadPartId: 'game-vocals', policy: 'local-1' as const,
      leadOwnershipPolicy: 'include-unverified' as const };
    const seen = leadOwnershipForPart(source, 'game-vocals', 'include-unverified')!;
    expect(seen.listenerRejectedCount).toBe(2);
    expect(seen.reviewOnlyCount).toBe(1);
    const preview = leadNotesForPolicy(source, 'game-vocals', 'include-unverified');
    expect(preview.map(n => n.id)).toEqual(['keep-1', 'uncertain-1', 'keep-inside-range', 'keep-2']);
    const draft = generateRecommendedVersion(source, settings).project;
    expect(rhythm(draft)).toEqual([[0, 2], [2, 1], [3, 1], [8, 2]]);
    expect(draft.arrangement?.report.warnings.join('\n')).toContain('2 个明确否决');
    expect(draft.arrangement?.report.warnings.join('\n')).toContain('1 个主唱归属待确认');
  });

  it('retains intentional manual edits and keeps accepted lock content', () => {
    const source = fixture();
    const settings = { ...options, leadPartId: 'game-vocals', policy: 'local-1' as const,
      leadOwnershipPolicy: 'include-unverified' as const };
    const current = generateArrangementVersion(source, settings).project;
    current.arrangement!.locks = [{ first: 2, last: 2 }];
    const next = markRejectedLeadRange(source, 2, 2);
    expect(rhythm(generateRecommendedVersion(next, settings, current).project)).toEqual(rhythm(current));
    Object.assign(next.parts[0].notes.find(n => n.id === 'uncertain-2')!, { origin: 'manual', midi: 70 });
    expect(leadNotesForPolicy(next, 'game-vocals', settings.leadOwnershipPolicy).map(n => n.id))
      .toContain('uncertain-2');
    expect(leadNotesForPolicy(next, 'game-vocals', settings.leadOwnershipPolicy).map(n => n.id))
      .not.toContain('uncertain-3');
  });

  it('refuses empty official Solo even with the override when the whole raw line was rejected', () => {
    const source = fixture();
    delete source.source.analysis;
    const next = markRejectedLeadRange(source, 1, source.measures);
    const settings = { ...options, policy: 'local-1' as const, leadOwnershipPolicy: 'include-unverified' as const };
    expect(() => arrangeForVoices(next, settings)).toThrow(/主唱归属/);
    expect(() => generateRecommendedVersion(next, settings)).toThrow(/主唱归属/);
  });

  it('uses inclusive measure bounds, including notes crossing a selected boundary', () => {
    const source = fixture();
    source.timeSignature = [3, 8];
    source.parts[0].notes = [note('overlap-start', 1.25, .5, 64), note('overlap-end', 2.75, .5, 65),
      note('after', 3, .5, 67)];
    const next = markRejectedLeadRange(source, 2, 2);
    expect(next.source.analysis?.leadOwnership?.intervals.at(-1)).toMatchObject({
      startBeat: 1.5, endBeat: 3, noteIds: ['overlap-start', 'overlap-end'],
    });
    expect(() => markRejectedLeadRange(source, 0, 1)).toThrow();
    expect(() => markRejectedLeadRange(source, 2, source.measures + 1)).toThrow();
  });

  it('still protects rejected source bars from intro cuts under the review-only override', () => {
    const source = markRejectedLeadRange(fixture(), 1, 1);
    expect(() => generateArrangementVersion(source, {
      ...options, trimIntroBars: 1, leadOwnershipPolicy: 'include-unverified',
    })).toThrow(/主唱归属/);
  });
});
