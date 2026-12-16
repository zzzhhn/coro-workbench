import type { AbsoluteElement, TuneObject } from 'abcjs';
import { beatsPerBar } from './music';
import type { MeasureRange } from './scoreWindow';
import type { AbcRenderResult, ScoreProject } from './types';

interface BeatAnchor {
  beat: number;
  x: number;
}

export interface ScoreSystem {
  svg: SVGSVGElement;
  firstBar: number;
  lastBar: number;
  top: number;
  bottom: number;
  anchors: BeatAnchor[][];
}

interface StaffGroup {
  line?: number;
  startx: number;
  staffs: Array<{ topLine?: number; bottomLine?: number }>;
  voices: Array<{ children: AbsoluteElement[] }>;
}

type ScoreClock = Pick<ScoreProject, 'measures' | 'timeSignature'>;

export function playheadX(anchors: readonly BeatAnchor[], beat: number): number {
  const nextIndex = anchors.findIndex(anchor => anchor.beat > beat);
  if (nextIndex < 0) return anchors[anchors.length - 1].x;
  const next = anchors[nextIndex];
  if (nextIndex === 0) return next.x;
  const previous = anchors[nextIndex - 1];
  return previous.x + (next.x - previous.x) * (beat - previous.beat) / (next.beat - previous.beat);
}

export function scorePlayhead(systems: readonly ScoreSystem[], beat: number, score: ScoreClock) {
  if (!Number.isFinite(beat)) return undefined;
  const measure = beatsPerBar(score);
  const position = Math.max(0, Math.min(score.measures * measure, beat));
  const bar = Math.min(score.measures, Math.floor(position / measure) + 1);
  let first = 0;
  let end = systems.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (systems[middle].firstBar <= bar) first = middle + 1;
    else end = middle;
  }
  const system = systems[first - 1];
  const anchors = system?.anchors[bar - system.firstBar];
  return anchors && { system, x: playheadX(anchors, position) };
}

/** Read ABCJS's positioned elements once per engraving, in each staff SVG's coordinates. */
export function readScoreSystems(
  svgs: SVGSVGElement[],
  tune: TuneObject | null | undefined,
  result: AbcRenderResult,
  score: ScoreClock,
  range?: MeasureRange,
): ScoreSystem[] {
  const groups = (tune?.engraver?.staffgroups ?? []) as StaffGroup[];
  const indicesByLine = new Map(groups.map((group, index) => [group.line ?? index, index]));
  const measure = beatsPerBar(score);
  const starts = result.systemMeasures ?? [];
  const windowEnd = range?.end ?? score.measures;
  let fallbackStart = range?.start ?? 1;
  let staffIndex = 0;
  const systems: ScoreSystem[] = [];
  for (const svg of svgs) {
    const staff = svg.querySelector('.abcjs-staff');
    if (!staff) continue;
    // ABCJS splits non-music content into SVGs too. Its line class pairs each
    // staff SVG with its original group even when a system is absent.
    const line = /\babcjs-l(\d+)\b/.exec(staff.getAttribute('class') ?? '');
    const fallbackIndex = staffIndex++;
    const index = line ? indicesByLine.get(Number(line[1])) : fallbackIndex;
    if (index === undefined) continue;
    const group = groups[index];
    const guide = group?.voices[0]?.children;
    if (!guide) continue;
    const firstBar = starts[index] ?? fallbackStart;
    const barlines = guide.filter(item => item.type === 'bar').map(item => item.x);
    const fallbackEnd = starts[index] === undefined ? firstBar + barlines.length : windowEnd + 1;
    const lastBar = Math.min(windowEnd, (starts[index + 1] ?? fallbackEnd) - 1);
    if (lastBar < firstBar) continue;
    fallbackStart = lastBar + 1;
    const firstColumn = Math.max(group.startx, ...guide.filter(item => item.type.startsWith('staff-extra')).map(item => item.x + item.w));
    const attacks = Array.from({ length: lastBar - firstBar + 1 }, () => new Map<number, number>());
    const wholeRests: number[] = [];
    for (const voice of group.voices) {
      let barIndex = 0;
      let beat = (firstBar - 1) * measure;
      for (const item of voice.children) {
        if (item.type === 'bar') {
          beat = (firstBar - 1 + ++barIndex) * measure;
          continue;
        }
        const points = attacks[barIndex];
        if (!points || (item.type !== 'note' && item.type !== 'rest')) continue;
        const rest = item.abcelem.rest?.type;
        if (!item.invisible && Number.isFinite(item.x)) {
          if (rest === 'whole' || rest === 'multimeasure') {
            wholeRests[barIndex] = Math.min(item.x + item.w / 2, wholeRests[barIndex] ?? Infinity);
          } else if (rest !== 'invisible' && rest !== 'invisible-multimeasure' && rest !== 'spacer') {
            const character = item.abcelem.startChar;
            const segment = character === undefined ? undefined : result.noteSegments?.[character];
            const barStart = (firstBar - 1 + barIndex) * measure;
            const measured = segment?.measured?.start;
            const onset = measured !== undefined && measured >= barStart && measured < barStart + measure
              ? measured : segment?.start ?? beat;
            const rounded = Math.round(onset * 1e6) / 1e6;
            points.set(rounded, Math.min(item.x, points.get(rounded) ?? Infinity));
          }
        }
        beat += item.durationClass * 4;
      }
    }
    const staffEdges = group.staffs.flatMap(staff => [staff.topLine, staff.bottomLine])
      .filter((value): value is number => value !== undefined && Number.isFinite(value));
    const view = svg.viewBox.baseVal;
    const anchors = attacks.map((points, i) => {
      const start = (firstBar - 1 + i) * measure;
      const end = start + measure;
      const right = barlines[i] ?? view.x + view.width - 14;
      const left = Math.min(right, points.get(start) ?? (barlines[i - 1] ?? firstColumn) + 5);
      const columns = [{ beat: start, x: left }];
      for (const [beat, x] of [...points].sort(([a], [b]) => a - b)) {
        if (start < beat && beat < end && columns[columns.length - 1].x < x && x < right)
          columns.push({ beat, x });
      }
      // ABCJS centers a whole-bar rest. Use that position at mid-bar when no
      // sounding voice or subdivided rest supplies a rhythmic column.
      const middle = wholeRests[i];
      if (!points.size && middle > left && middle < right) columns.push({ beat: start + measure / 2, x: middle });
      columns.push({ beat: end, x: right });
      return columns;
    });
    systems.push({
      svg, firstBar, lastBar, anchors,
      top: staffEdges.length ? Math.min(...staffEdges) - 4 : view.y + 4,
      bottom: staffEdges.length ? Math.max(...staffEdges) + 4 : view.y + view.height - 4,
    });
  }
  return systems;
}
