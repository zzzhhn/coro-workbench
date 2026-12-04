export type DotCount = 0 | 1 | 2 | 3;

export const writtenDurationBases = [
  [8, 'breve'], [4, 'whole'], [2, 'half'], [1, 'quarter'], [0.5, 'eighth'],
  [0.25, '16th'], [0.125, '32nd'], [0.0625, '64th'],
] as const;

const dotCounts: readonly DotCount[] = [0, 1, 2, 3];

/** Successive dots each add half as much time as the previous dot. */
export const dotMultiplier = (dots: number) => 2 - 1 / 2 ** dots;

export const writtenPlainDurations = writtenDurationBases.flatMap(([base, type]) => dotCounts.map(dots => ({
  base, type, dots, duration: base * dotMultiplier(dots),
})));

const byDuration = new Map(writtenPlainDurations.map(value => [value.duration, value]));

export function writtenDurationValue(duration: number) {
  const aligned = Math.round(duration * 1920) / 1920;
  return Math.abs(duration - aligned) < 1e-8 ? byDuration.get(aligned) : undefined;
}

/** Preserve the half tick needed for a triple-dotted 64th at 960 ticks per beat. */
export function hasWrittenHalfTick(beat: number): boolean {
  const ticks = beat * 1920;
  return Math.abs(ticks - Math.round(ticks)) < 1e-7 && Math.round(ticks) % 2 !== 0;
}

export const roundWrittenBeat = (beat: number) => hasWrittenHalfTick(beat)
  ? Math.round(beat * 1920) / 1920
  : Math.round(beat * 960) / 960;
