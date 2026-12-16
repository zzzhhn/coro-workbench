import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import ArrangeDialog from '../src/components/ArrangeDialog';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import {
  changeArrangementLead, changeArrangementMethod, initialArrangementOptions, preferredArrangementLead,
} from '../src/lib/arrangementDefaults';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { createBlankProject } from '../src/lib/demo';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function note(id: string, midi: number, start: number, lyric?: string): NoteEvent {
  return { id, midi, start, duration: 2, lyric, velocity: 0.7, origin: 'manual' };
}

function score(): ScoreProject {
  const project = createBlankProject();
  const [piano] = project.parts;
  project.tempo = 68;
  project.measures = 4;
  project.source.kind = 'musicxml';
  project.parts = [
    { ...piano, role: 'instrument', notes: [0, 4, 8, 12].flatMap(start =>
      [48, 60, 64, 67].map(midi => note(`piano-${start}-${midi}`, midi, start))) },
    { ...piano, id: 'voice', name: '人声', role: 'instrument', program: 53,
      notes: [0, 4, 8, 12].map(start => note(`voice-${start}`, 72, start, '唱')) },
  ];
  return project;
}

const initial = (project: ScoreProject) => initialArrangementOptions(project, preferredArrangementLead(project));
const dialog = (project: ScoreProject, current?: ScoreProject) => renderToStaticMarkup(createElement(ArrangeDialog, {
  project, current, onClose() {}, onArrange() {},
}));

describe('the workbench arrangement choice', () => {
  it('recommends the written voice and accompaniment, and passes the selection to the real version generator', () => {
    const source = score();
    const options = initial(source);
    expect(options).toMatchObject({
      leadPartId: 'voice', engine: 'source-chant', accompanimentIds: ['piano'],
      bassPartId: 'piano', sourceInterludes: 'compact',
    });
    expect(dialog(source)).toContain('<option value="source-chant" selected="">源谱吟唱（推荐）</option>');
    const { project } = generateArrangementVersion(source, options);
    expect(project.arrangement?.options).toMatchObject(options);
    expect(project.parts[0].notes.map(n => [n.midi, n.start, n.lyric])).toEqual(
      source.parts[1].notes.map(n => [n.midi, n.start, n.lyric]),
    );
  });

  it('offers open chant for two returning phrases with a third part while retaining the written backing', () => {
    const source = score();
    const [, voice] = source.parts;
    voice.notes = [[72, 74, 72], [72, 71, 72], [74, 76, 74], [74, 73, 74]].flatMap((phrase, bar) =>
      phrase.map((pitch, beat) => ({ ...note(`lead-${bar}-${beat}`, pitch, bar * 4 + beat, '唱'), duration: 1 })),
    );
    expect(recommendDraft(source, voice, smallChoir).engine).toBe('source-chant');
    source.parts.push({ ...source.parts[0], id: 'strings', name: '弦乐', program: 48,
      notes: [0, 4, 8, 12].map(start => note(`strings-${start}`, 67, start)) });
    const base = initial(source);
    expect(base.engine).toBe('source-chant');
    expect(recommendDraft(source, voice, smallChoir)).toMatchObject({ ...base, engine: 'open-chant' });
    const html = dialog(source);
    expect(html).toContain('<option value="open-chant" selected="">舒展吟唱（推荐）</option>');
    expect(html).toContain('<option value="source-chant">源谱吟唱</option>');
  });

  it('keeps melody-only, monophonic accompaniment, or audio-derived projects on the general harmony path', () => {
    const source = score();
    const [piano, voice] = source.parts;
    const leadOnly = { ...source, parts: [voice] };
    expect(initial(leadOnly)).toMatchObject({ leadPartId: 'voice' });
    expect(initial(leadOnly).engine).toBeUndefined();
    expect(dialog(leadOnly)).toContain('<option value="v2" selected="">合唱配和声（推荐）</option>');
    expect(dialog(leadOnly)).toContain('<option value="source-chant" disabled="">源谱吟唱</option>');
    const leadSheet = { ...leadOnly, chords: [{ start: 0, duration: 16, symbol: 'C', pitches: [48, 52, 55] }] };
    expect(initial(leadSheet).engine).toBeUndefined();
    expect(dialog(leadSheet)).toContain('沿用谱上的和弦标记');
    expect(initial({ ...source, parts: [voice, { ...piano, notes: piano.notes.filter(n => n.midi === 48) }] }).engine).toBeUndefined();
    expect(initial({ ...source, source: { ...source.source, kind: 'audio' } }).engine).toBeUndefined();
    source.source.kind = 'omr';
    voice.name = '识谱声部 2';
    voice.notes = voice.notes.map(({ lyric: _lyric, ...note }) => note);
    expect(initial(source).engine).toBeUndefined();
  });

  it('uses a written bass line for a faster score with clear accompaniment', () => {
    const source = score();
    source.tempo = 112;
    source.parts.push({ ...source.parts[0], id: 'bass', name: '贝斯', program: 33, role: 'bass',
      notes: [0, 4, 8, 12].map(start => note(`bass-${start}`, 43, start)) });
    expect(initial(source)).toMatchObject({ engine: 'groove', bassPartId: 'bass', leadPartId: 'voice' });
  });

  it('retains a reopened legacy choice and reproduces explicitly saved source settings', () => {
    const source = score();
    const auto = initial(source);
    const legacy = { ...auto, engine: undefined, sourceInterludes: undefined, accompanimentIds: undefined, bassPartId: undefined };
    const current = generateArrangementVersion(source, legacy).project;
    expect(dialog(source, current)).toContain('<option value="v2" selected="">合唱配和声</option>');
    expect(dialog(source, current)).toContain('采用推荐方式');
    expect(initialArrangementOptions(source, preferredArrangementLead(source), current.arrangement?.options).engine).toBeUndefined();

    const custom = { ...auto, engine: 'open-chant', sourceInterludes: 'preserve', variant: 2 } as const;
    const saved = generateArrangementVersion(source, custom).project;
    const reopened = initialArrangementOptions(source, preferredArrangementLead(source), saved.arrangement?.options);
    expect(reopened).toMatchObject(custom);
    expect(dialog(source, saved)).toContain('<option value="preserve" selected="">保留原谱长度</option>');
    expect(generateArrangementVersion(source, reopened, saved).identical).toBe(true);
  });

  it('lets a singer keep a locked passage while restoring the original interlude length', () => {
    const source = score();
    const current = generateArrangementVersion(source, initial(source)).project;
    current.measures = 3;
    current.arrangement!.measureMap = [1, 3, 4];
    current.arrangement!.locks = [{ first: 2, last: 2 }];
    const html = dialog(source, current);
    expect(html.match(/内部间奏<select([^>]*)>/)?.[1]).toBeDefined();
    expect(html.match(/内部间奏<select([^>]*)>/)?.[1]).not.toContain('disabled');
    expect(html).not.toMatch(/<option[^>]*disabled[^>]*value="v2"|<option[^>]*value="v2"[^>]*disabled/);
  });

  it('recomputes an automatic choice when the lead changes and retains a manual method', () => {
    const source = score();
    const auto = initial(source);
    const [piano] = source.parts;
    const suggestion = changeArrangementLead(source, auto, piano, true);
    expect(suggestion.engine).toBeUndefined();
    expect(suggestion.accompanimentIds).toBeUndefined();
    const manual = changeArrangementMethod(auto, { engine: 'lyrical' });
    expect(changeArrangementLead(source, manual, piano, false)).toMatchObject({ engine: 'lyrical', leadPartId: 'piano' });
  });
});

const bundle = process.env.CORO_PIANO_LEAD_TEST_BUNDLE ?? '';
it.runIf(Boolean(bundle))('recommends piano staves and the lower-staff bass in a local vocal and piano OMR score', () => {
  const archive = unzipSync(readFileSync(bundle), { filter: entry => entry.name === 'manifest.json' });
  const source: ScoreProject = JSON.parse(strFromU8(archive['manifest.json'])).workspace.source;
  const voice = source.parts.find(part => part.name === '人声')!;
  const piano = source.parts.find(part => part.name === '钢琴')!;
  const options = initial(source);
  const backing = {
    leadPartId: voice.id, sourceInterludes: 'compact',
    accompanimentIds: [`${piano.id}::staff-1`, `${piano.id}::staff-2`], bassPartId: `${piano.id}::staff-2`,
  };
  expect(options).toMatchObject({ ...backing, engine: 'source-chant' });
  expect(generateArrangementVersion(source, options).project.arrangement?.options).toMatchObject(options);
  const recommended = recommendDraft(source, voice, smallChoir);
  expect(recommended).toMatchObject(backing);
  const label = recommended.engine === 'open-chant' ? '舒展吟唱' : '源谱吟唱';
  expect(dialog(source)).toContain(`<option value="${recommended.engine}" selected="">${label}（推荐）</option>`);
  expect(generateRecommendedVersion(source, recommended).project.arrangement?.options).toMatchObject(backing);
});

it('a new groove draft is the full texture, and an explicit choice is kept', async () => {
  const source = score();
  source.source.kind = 'omr';
  source.tempo = 120;
  source.chords = [{ start: 0, duration: 16, symbol: 'C', pitches: [48, 52, 55] }];
  // The written voice in this fixture is a generic staff, not a role; name it
  // so the recommend step sees the same evidence a proofread score gives it.
  source.parts[1] = { ...source.parts[1], id: 'voice', role: 'lead', roleSource: 'manual' };
  // A conductor's score has a bottom line; the groove method needs it.
  source.parts.push({ ...source.parts[0], id: 'cello', name: '大提琴', role: 'bass',
    notes: [0, 4, 8, 12].map(start => note(`cello-${start}`, 43, start)) });
  const options = initialArrangementOptions(source, source.parts[1]);
  // The proof reading of a score names a real melody and a bass, so a first
  // draft should already be the version that filled the harmony.
  expect(options.harmonyTexture).toBe('colored');
  expect(options.sopranoEnsemble).toBe('choir');
  expect(options.bassContinuity).toBe('chord');
  // Regenerating an older groove project inherits the full texture...
  expect(options.engine).toBe('groove');
  const reopened = initialArrangementOptions(source, source.parts[1], {
    ...options, harmonyTexture: undefined, sopranoEnsemble: undefined, bassContinuity: undefined });
  expect(reopened.harmonyTexture).toBe('colored');
  // ...but a choice the user made is never overwritten.
  const chosen = initialArrangementOptions(source, source.parts[1], {
    ...options, harmonyTexture: 'static', sopranoEnsemble: 'plain', bassContinuity: 'source' });
  expect([chosen.harmonyTexture, chosen.sopranoEnsemble, chosen.bassContinuity]).toEqual(['static', 'plain', 'source']);
  // Choosing a non-groove method clears the groove-only options.
  const v2 = changeArrangementMethod({ ...options }, {});
  expect([v2.harmonyTexture, v2.sopranoEnsemble, v2.bassContinuity]).toEqual([undefined, undefined, undefined]);
});
