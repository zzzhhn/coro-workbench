import type { TuneObject } from 'abcjs';
import { guitarFrets, openGuitarStrings } from './guitarTab';
import type { ScoreSystem } from './scorePlayhead';
import { lookupSymbol, signatureAt } from './symbolTools';
import type { AbcRenderResult, ScorePart } from './types';

const NS = 'http://www.w3.org/2000/svg';
type StaffMap = NonNullable<AbcRenderResult['staffMap']>[number];
type Selectable = ReturnType<TuneObject['getSelectableArray']>[number];

interface TabRange {
  start: number;
  stop: number;
  left: number;
  right: number;
}

interface TabDigit {
  string: number;
  fret: number | undefined;
  x: number;
}

function svgElement<K extends keyof SVGElementTagNameMap>(parent: SVGElement, tag: K, attrs: Record<string, string | number>) {
  const child = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) child.setAttribute(name, String(value));
  parent.appendChild(child);
  return child;
}

function tabRanges(part: ScorePart, staff: number, system: ScoreSystem, length: number, left: number, right: number): TabRange[] {
  const begin = (system.firstBar - 1) * length;
  const finish = system.lastBar * length;
  const interior = (part.symbols ?? []).filter((mark) => mark.staff === staff &&
    mark.beat > begin && mark.beat < finish && lookupSymbol(mark.tool)?.group === 'clefs');
  const points = [begin, ...interior.map(({ beat }) => beat).sort((a, b) => a - b), finish];
  const boundaryX = (beat: number) => {
    const index = Math.round((beat - begin) / length) - 1;
    return index < 0 ? left : system.anchors[index]?.at(-1)?.x ?? right;
  };
  return points.slice(0, -1).flatMap((start, index) =>
    signatureAt(part, staff, start, 'clefs')?.tool === 'clef-tab'
      ? [{ start, stop: points[index + 1], left: boundaryX(start), right: points[index + 1] === finish ? right : boundaryX(points[index + 1]) }]
      : [],
  );
}

function perforatedLine(left: number, right: number, y: number, thickness: number, gaps: number[][]): string {
  let start = left;
  const chunks: string[] = [];
  const draw = (from: number, to: number) => {
    if (from < to) chunks.push(`M ${from} ${y} H ${to} v ${thickness} H ${from} Z`);
  };
  for (const [before, after] of gaps) {
    draw(start, Math.min(right, before));
    start = Math.max(start, after);
  }
  draw(start, right);
  return chunks.join(' ');
}

function voiceOf(node: Element): number {
  return Number(/\babcjs-v(\d+)\b/.exec(node.getAttribute('class') ?? '')?.[1]);
}

/** Use ABCJS's columns and note targets, with six strings only where the TAB clef is active. */
export function engraveGuitarTab(
  system: ScoreSystem, staff: SVGGElement, part: ScorePart, map: StaffMap,
  result: AbcRenderResult, selectables: Selectable[], length: number,
) {
  const nativeLines = [...staff.querySelectorAll<SVGPathElement>('path:not([data-tab-sixth])')].slice(0, 5);
  if (nativeLines.length < 5) return;
  const boxes = nativeLines.map(path => {
    const original = path.dataset.tabOriginal;
    if (original) path.setAttribute('d', original);
    return path.getBBox();
  });
  const box = boxes[0];
  const left = box.x, right = box.x + box.width;
  const ranges = tabRanges(part, map.staffNumber, system, length, left, right);
  if (!ranges.length) return;
  const svg = system.svg;
  const baseVoice = voiceOf(staff);
  const nextStaff = staff.nextElementSibling?.classList.contains('abcjs-staff') ? staff.nextElementSibling : undefined;
  const nextVoice = nextStaff ? voiceOf(nextStaff) : baseVoice + map.voiceIds.length;
  const isThisStaff = (node: Element) => {
    const index = voiceOf(node);
    return index >= baseVoice && index < nextVoice;
  };
  const stringSpace = (boxes[4].y - box.y) / 4;
  const center = (string: number) => box.y + box.height / 2 + string * stringSpace;
  const rangeAt = (beat: number) => ranges.find(({ start, stop }) => beat >= start - 1e-6 && beat < stop - 1e-6);
  const digits: TabDigit[] = [];
  const tabMeasures = new Set<number>();
  for (const range of ranges)
    for (let beat = range.start; beat < range.stop - 1e-6; beat += length)
      tabMeasures.add(Math.round(beat / length) + 1 - system.firstBar);
  for (const selected of selectables) {
    const node = selected.svgEl as SVGElement;
    const character = selected.absEl?.abcelem?.startChar;
    const segment = character === undefined ? undefined : result.noteSegments?.[character];
    if (!node || node.ownerSVGElement !== svg || !segment || segment.partId !== part.id ||
        !isThisStaff(node) || !rangeAt(segment.start) || !segment.midiPitches?.length) continue;
    node.querySelector('.coro-tab-digits')?.remove();
    const head = node.querySelector<SVGPathElement>('.abcjs-notehead');
    if (!head) continue;
    const headBox = head.getBBox();
    const x = node.dataset.tabHeadX !== undefined ? Number(node.dataset.tabHeadX) : headBox.x + headBox.width / 2;
    node.dataset.tabHeadX = String(x);
    const group = svgElement(node, 'g', { class: 'coro-tab-digits' });
    for (const glyph of node.querySelectorAll<SVGElement>('.abcjs-notehead, .abcjs-stem, .abcjs-ledger, .abcjs-accidental, [data-name^="flags."], [data-name="dot"]'))
      glyph.setAttribute('display', 'none');
    const pitches = segment.midiPitches;
    const positions = guitarFrets(pitches);
    positions.forEach((position, index) => {
      const midi = pitches[index];
      const string = position?.string ?? (midi < openGuitarStrings[5] ? 5 : 0);
      const column = position ? x : x + 6 + index * 4;
      const label = svgElement(group, 'text', { x: column, y: center(string) + 2.9,
        'font-family': 'Helvetica, sans-serif', 'font-size': 8.5, 'font-weight': 600,
        'text-anchor': 'middle', fill: 'currentColor', 'data-tab-string': string + 1,
        'data-tab-fret': position?.fret ?? 'unplayable' });
      label.textContent = position ? String(position.fret) : '×';
      digits.push({ string, fret: position?.fret, x: column });
    });
  }
  for (const beam of svg.querySelectorAll<SVGElement>('.abcjs-beam-elem')) {
    const measure = Number(/\babcjs-m(\d+)\b/.exec(beam.getAttribute('class') ?? '')?.[1]);
    if (isThisStaff(beam) && tabMeasures.has(measure)) beam.setAttribute('display', 'none');
  }
  // ABC's percussion clef reserves horizontal room for our stacked TAB label.
  for (const clef of svg.querySelectorAll<SVGGElement>('.abcjs-clef')) {
    if (!isThisStaff(clef) || !clef.querySelector('[data-name="clefs.perc"]')) continue;
    const clefX = Number(clef.dataset.tabClefX ?? clef.getBBox().x);
    if (!ranges.some(range => clefX >= range.left && clefX < range.right)) continue;
    clef.dataset.tabClefX = String(clefX);
    clef.setAttribute('display', 'none');
  }
  const thickness = box.height || 0.7;
  const gaps = (string: number, start: number, stop: number) => digits
    .filter(digit => digit.string === string && digit.x >= start && digit.x <= stop)
    .map(({ x, fret }) => [x - ((fret ?? 0) > 9 ? 5.6 : 3.5), x + ((fret ?? 0) > 9 ? 5.6 : 3.5)])
    .concat(string >= 1 && string <= 3 ? ranges.map(range => [range.left + 4, range.left + 14]) : [])
    .sort((a, b) => a[0] - b[0]);
  const leading = svgElement(staff, 'g', { class: 'coro-tab-labels', 'pointer-events': 'none' });
  for (const [string, path] of nativeLines.entries()) {
    path.dataset.tabOriginal ??= path.getAttribute('d') ?? '';
    path.setAttribute('d', perforatedLine(left, right, boxes[string].y, thickness, gaps(string, left, right)));
  }
  for (const range of ranges) {
    svgElement(staff, 'path', { d: perforatedLine(range.left, range.right, center(5) - thickness / 2, thickness,
      gaps(5, range.left, range.right)), fill: 'currentColor', 'data-tab-sixth': '', 'pointer-events': 'none' });
    const label = svgElement(leading, 'text', { x: range.left + 9, y: center(1) + 3, 'text-anchor': 'middle',
      'font-family': 'Helvetica, sans-serif', 'font-size': 9.5, 'font-weight': 700, fill: 'currentColor' });
    label.setAttribute('aria-label', '吉他六线谱');
    label.setAttribute('data-tab-clef', '');
    for (const [index, letter] of ['T', 'A', 'B'].entries())
      svgElement(label, 'tspan', { x: range.left + 9, y: center(index + 1) + 3 }).textContent = letter;
    const barEdges = [
      ...system.anchors.map(anchors => anchors.at(-1)?.x ?? 0),
      ...(range.left === left ? [left] : [range.left]),
    ].filter(x => x >= range.left - 1e-6 && x <= range.right + 1e-6);
    for (const x of new Set(barEdges))
      svgElement(leading, 'line', { x1: x, x2: x, y1: center(4), y2: center(5), stroke: 'currentColor', 'stroke-width': thickness });
  }
}
