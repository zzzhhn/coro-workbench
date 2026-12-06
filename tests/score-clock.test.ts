import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { scoreClock } from '../src/lib/scoreClock';
import type { StaffSymbol } from '../src/lib/types';

function fixture(symbols: StaffSymbol[]) {
  const project = createBlankProject();
  project.tempo = 75;
  project.measures = 4;
  project.timeSignature = [4, 4];
  project.parts[0].symbols = symbols;
  return project;
}

it('keeps the written pulse before a rit. and inverts time for seeks and playhead movement', () => {
  const p = fixture([{ tool: 'tempo-rit', staff: 1, beat: 8, endBeat: 16 }]);
  p.parts.push({ ...p.parts[0], id: 'duplicate' });
  const clock = scoreClock(p);
  expect(clock.seconds(8)).toBeCloseTo(6.4);
  expect(clock.seconds(16) - clock.seconds(8)).toBeCloseTo(8 * (60 / 75 + 60 / 54) / 2);
  expect(clock.seconds(16) - clock.seconds(15)).toBeGreaterThan(clock.seconds(9) - clock.seconds(8));
  for (let beat = 0; beat <= 17; beat += 0.125)
    expect(clock.beat(clock.seconds(beat))).toBeCloseTo(beat, 9);
});

it('holds the slower pulse until a tempo and preserves the elapsed time at the reset', () => {
  const clock = scoreClock(fixture([
    { tool: 'tempo-a-tempo', staff: 1, beat: 12 },
    { tool: 'tempo-rit', staff: 1, beat: 0, endBeat: 8 },
  ]));
  expect(clock.seconds(12) - clock.seconds(8)).toBeCloseTo(4 * 60 / 54);
  expect(clock.seconds(16) - clock.seconds(12)).toBeCloseTo(3.2);
  expect(clock.beat(clock.seconds(12) - 60 / 54)).toBeCloseTo(11);
});

it('uses the written meter for a point marking without changing an unmarked score', () => {
  const p = fixture([]);
  p.timeSignature = [6, 8];
  expect(scoreClock(p).seconds(12)).toBeCloseTo(9.6);
  p.parts[0].symbols = [{ tool: 'tempo-rit', staff: 1, beat: 3 }];
  const clock = scoreClock(p);
  expect(clock.seconds(9) - clock.seconds(3)).toBeCloseTo(6 * (60 / 75 + 60 / 54) / 2);
  expect(clock.seconds(12) - clock.seconds(9)).toBeCloseTo(3 * 60 / 54);
});
