import type { TuneObject } from 'abcjs';
import { expect, it } from 'vitest';
import { readScoreSystems, scorePlayhead } from '../src/lib/scorePlayhead';
import type { AbcRenderResult, ScoreProject } from '../src/lib/types';

const score = { measures: 12, timeSignature: [4, 4] } satisfies Pick<ScoreProject, 'measures' | 'timeSignature'>;
const range = { start: 5, end: 8 };
const result: AbcRenderResult = {
  abc: '',
  noteMap: {},
  systemMeasures: [5, 7],
  noteSegments: {
    10: { partId: 'lead', noteIds: ['held'], midiPitches: [60], start: 16, duration: 1 },
    11: { partId: 'lead', noteIds: ['held'], midiPitches: [60], start: 17, duration: 1, measured: { start: 17.25, duration: 1 } },
  },
};

function svgForLine(line?: number) {
  return {
    querySelector: () => line === undefined ? null : { getAttribute: () => `abcjs-staff abcjs-l${line}` },
    viewBox: { baseVal: { x: 0, y: 0, width: 480, height: 130 } },
  } as unknown as SVGSVGElement;
}

function element(type: string, x: number, durationClass = 0, abcelem = {}, w = 12) {
  return { type, x, durationClass, abcelem, w };
}

const tune = { engraver: { staffgroups: [
  {
    line: 0,
    startx: 28,
    staffs: [{ topLine: 20, bottomLine: 44 }, { topLine: 88, bottomLine: 112 }],
    voices: [
      { children: [
        element('staff-extra clef', 28),
        element('note', 100, 0.25, { startChar: 10 }),
        element('note', 132, 0.25, { startChar: 11 }),
        element('rest', 172, 0.5, { rest: { type: 'rest' } }),
        element('bar', 240),
        element('rest', 320, 1, { rest: { type: 'whole' } }),
        element('bar', 430),
      ] },
      { children: [
        element('rest', 158, 1, { rest: { type: 'whole' } }), element('bar', 240),
        element('rest', 320, 1, { rest: { type: 'whole' } }), element('bar', 430),
      ] },
    ],
  },
  {
    line: 2,
    startx: 28,
    staffs: [{ topLine: 140, bottomLine: 172 }],
    voices: [{ children: [element('note', 88, 1), element('bar', 210), element('note', 222, 1), element('bar', 430)] }],
  },
] } } as unknown as TuneObject;

it('aligns absolute window beats with tied notes, rests, barlines and every staff edge', () => {
  const first = svgForLine(0);
  const second = svgForLine(2);
  const systems = readScoreSystems([first, svgForLine(), second], tune, result, score, range);
  expect(systems.map(({ firstBar, lastBar }) => [firstBar, lastBar])).toEqual([[5, 6], [7, 8]]);
  expect(systems[0]).toMatchObject({ top: 16, bottom: 116 });
  expect(scorePlayhead(systems, 16, score)).toEqual({ system: systems[0], x: 100 });
  expect(scorePlayhead(systems, 17.25, score)?.x).toBe(132);
  expect(scorePlayhead(systems, 18, score)?.x).toBe(172);
  expect(scorePlayhead(systems, 22, score)?.x).toBe(326);
  expect(systems[0].anchors[1].at(-1)?.x).toBe(430);
  expect(scorePlayhead(systems, 24, score)?.system.svg).toBe(second);
  expect(scorePlayhead(systems, 32, score)).toBeUndefined();
  expect(scorePlayhead(systems, 15.99, score)).toBeUndefined();
  expect(scorePlayhead(systems, 32, { ...score, measures: 8 })?.x).toBe(430);
});

it('preserves the absolute bar numbers when an engraved system is missing', () => {
  const systems = readScoreSystems([svgForLine(2)], tune, result, score, range);
  expect(scorePlayhead(systems, 16, score)).toBeUndefined();
  expect(scorePlayhead(systems, 24, score)?.system.firstBar).toBe(7);
  expect(readScoreSystems([svgForLine(0)], null, result, score, range)).toEqual([]);
});
