import abcjs from 'abcjs';
import { XMLParser } from 'fast-xml-parser';
import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { prepareEngravingTune } from '../src/lib/engraving';
import { fromMusicXml, toAbc, toMusicXml } from '../src/lib/music';

function choir() {
  const project = createBlankProject();
  project.measures = 4;
  project.arrangement = {
    options: { preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: false, transpose: 0 },
    report: { warnings: [], changes: [], ranges: [] },
  };
  const tenor = project.parts[0];
  Object.assign(tenor, {
    id: 'voice-t', name: 'Tenor', shortName: 'T.', role: 'harmony', clef: 'treble8',
    instrument: 'choir_aahs', program: 52,
  });
  tenor.notes = [[0, 4, 54], [5.5, 1, 60], [6.5, .75, 62], [10.5, .5, 64], [12, 4, 54]]
    .map(([start, duration, midi], index) => ({
      id: `note-${index}`, start, duration, midi, velocity: .8, origin: 'arranged',
      ...(index >= 1 && index <= 3 ? { staff: 1, voice: '1' } : {}),
    }));
  return { project, tenor };
}

it('shows the full intervening rests when generated fragments share the default choir voice', () => {
  const { project, tenor } = choir();
  const original = structuredClone(project);
  const result = toAbc(project, [tenor.id], { measureRange: { start: 2, end: 3 } });
  expect(result.staffMap?.[0].voiceIds).toEqual(['P1V1']);
  const tune = prepareEngravingTune(abcjs.parseOnly(result.abc)[0], result, true);
  const voice = tune.lines.find((line) => line.staff)?.staff?.[0].voices?.[0] ?? [];
  const bars: Array<Array<[string, number]>> = [[]];
  for (const event of voice) {
    if (event.el_type === 'bar') bars.push([]);
    if (event.el_type === 'note') bars.at(-1)!.push([event.rest?.type ?? 'note', event.duration * 4]);
  }
  const expected = [
    [['rest', 1.5], ['note', 1], ['note', .75], ['rest', .75]],
    [['rest', 2], ['rest', .5], ['note', .5], ['rest', 1]],
  ];
  expect(bars.filter((bar) => bar.length)).toEqual(expected);
  expect([...new Set(Object.values(result.writtenRests ?? {}))].map(({ writtenRest }) =>
    [writtenRest.start, writtenRest.duration, writtenRest.voice],
  )).toEqual([[4, 1.5, '1'], [7.25, .75, '1'], [8, 2, '1'], [10, .5, '1'], [11, 1, '1']]);

  const xml = toMusicXml(project, [tenor.id]);
  expect(xml).not.toMatch(/print-object="no"|<backup>/);
  const score = new XMLParser().parse(xml)['score-partwise'];
  const measures = score.part.measure;
  const divisions = measures[0].attributes.divisions;
  expect(measures.slice(1, 3).map((bar: { note: Array<{ rest?: string; duration: number }> }) =>
    bar.note.map((note) => [note.rest === undefined ? 'note' : 'rest', note.duration / divisions]),
  )).toEqual(expected);
  expect(fromMusicXml(xml).parts[0].notes.filter(({ midi }) => midi !== null).map(({ midi, start, duration }) =>
    [midi, start, duration],
  )).toEqual(tenor.notes.map(({ midi, start, duration }) => [midi, start, duration]));
  expect(project).toEqual(original);
});

it.each(['overlap', 'chord', 'manual', 'second-voice'] as const)('retains separate lanes for %s', (variant) => {
  const { project, tenor } = choir();
  if (variant === 'overlap') tenor.notes[0].duration = 6;
  if (variant === 'chord') Object.assign(tenor.notes[0], { start: 5.5, duration: 1 });
  if (variant === 'manual') tenor.notes[1].origin = 'manual';
  if (variant === 'second-voice') tenor.notes[1].voice = '2';

  expect(toAbc(project).staffMap?.flatMap((staff) => staff.voiceIds)).toHaveLength(2 + Number(variant === 'second-voice'));
  expect(toMusicXml(project)).toContain('<backup>');
});
