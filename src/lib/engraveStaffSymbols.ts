import type { TuneObject } from 'abcjs';
import type { AbcRenderResult, ScoreProject, StaffSymbol } from './types';
import { playheadX, readScoreSystems, type ScoreSystem } from './scorePlayhead';
import type { MeasureRange } from './scoreWindow';
import { systemStaffMap } from './engraving';
import { lookupSymbol } from './symbolTools';
import { engraveGuitarTab } from './engraveGuitarTab';

const NS = 'http://www.w3.org/2000/svg';
function element(parent: SVGElement, tag: string, attrs: Record<string, string | number>) {
  const child = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) child.setAttribute(name, String(value));
  parent.appendChild(child);
  return child;
}
function line(g: SVGElement, x1: number, y1: number, x2: number, y2: number, dashed = false) {
  return element(g, 'line', {
    x1,
    y1,
    x2,
    y2,
    stroke: 'currentColor',
    'stroke-width': 1.1,
    ...(dashed ? { 'stroke-dasharray': '4 2' } : {}),
  });
}
function label(g: SVGElement, x: number, y: number, value: string, style = '') {
  // svg2pdf otherwise inherits the staff's pen and outlines even tiny tempo text.
  element(g, 'text', { x, y, fill: 'currentColor', stroke: 'none', 'font-size': 13, style }).textContent =
    value;
}
function drawFrets(g: SVGElement, x: number, y: number, frets: number[]) {
  const positive = frets.filter((n) => n > 0);
  const first = positive.length && Math.max(...positive) > 4 ? Math.min(...positive) : 1;
  const count = Math.max(4, ...positive.map((n) => n - first + 1));
  const height = 27,
    step = height / count;
  for (let i = 0; i < 6; i++) line(g, x + i * 4, y, x + i * 4, y + height);
  for (let i = 0; i <= count; i++) line(g, x, y + i * step, x + 20, y + i * step);
  frets.forEach((f, i) => {
    const cx = x + i * 4;
    if (f > 0) element(g, 'circle', { cx, cy: y + (f - first + 0.5) * step, r: 1.8, fill: 'currentColor' });
    else if (f === 0)
      element(g, 'circle', {
        cx,
        cy: y - 3,
        r: 1.2,
        stroke: 'currentColor',
        fill: 'none',
        'stroke-width': 0.7,
      });
    else {
      line(g, cx - 1.2, y - 4, cx + 1.2, y - 1.6);
      line(g, cx + 1.2, y - 4, cx - 1.2, y - 1.6);
    }
  });
  if (first > 1) label(g, x - 12, y + 8, String(first));
}
function xAt(system: ScoreSystem, beat: number, length: number) {
  const i = Math.max(0, Math.min(system.anchors.length - 1, Math.floor(beat / length) + 1 - system.firstBar));
  return playheadX(system.anchors[i], beat);
}
function ink(
  g: SVGElement,
  m: StaffSymbol,
  x: number,
  end: number,
  y: number,
  first: boolean,
  last: boolean,
  startFraction: number,
  endFraction: number,
  slideY: number,
) {
  const tool = lookupSymbol(m.tool);
  if (!tool) return;
  const w = end - x;
  if (m.tool === 'crescendo' || m.tool === 'diminuendo') {
    const aperture = (fraction: number) => 3.5 * (m.tool === 'crescendo' ? fraction : 1 - fraction);
    const a = aperture(startFraction),
      b = aperture(endFraction);
    line(g, x, y - a, end, y - b);
    line(g, x, y + a, end, y + b);
    return;
  }
  if (tool.group === 'fretboards' && m.frets) {
    drawFrets(g, x - 7, y - 28, m.frets);
    return;
  }
  if (tool.group === 'glissando' || m.tool === 'guitar-vibrato') {
    const dy = tool.group === 'glissando' ? slideY : 0;
    if (m.tool === 'glissando-straight' || m.tool === 'portamento') line(g, x, y, end, y + dy);
    else {
      const points = Array.from({ length: Math.max(2, Math.ceil(w / 2)) }, (_, i) => {
        const f = i / (Math.max(2, Math.ceil(w / 2)) - 1);
        return `${x + w * f},${y + dy * f + Math.sin(f * w * 1.15) * 1.3}`;
      });
      element(g, 'polyline', {
        points: points.join(' '),
        stroke: 'currentColor',
        fill: 'none',
        'stroke-width': 1.1,
      });
    }
    return;
  }
  const isDynamic = tool.group === 'dynamics';
  const str = m.tool === 'text' ? (m.text ?? '') : tool.notation;
  if (m.tool === 'pedal-change' || m.tool === 'pedal-end') {
    label(g, x, y, m.tool === 'pedal-end' ? '✱' : '✱ Ped.');
    return;
  }
  let offset = 0;
  if (first) {
    label(
      g,
      x,
      y,
      str,
      isDynamic ? 'font: bold italic 17px Georgia,serif' : 'font: italic 13px Georgia,serif',
    );
    offset = str.length * 6 + 4;
  }
  if (m.endBeat !== undefined) {
    if (m.tool === 'pedal-mark') {
      if (last) label(g, end - 5, y, '✱');
      return;
    }
    if (x + offset < end) line(g, x + offset, y - 3, end, y - 3, tool.group !== 'pedal-lines');
    if (last) line(g, end, y - 3, end, y + (tool.group === 'pedal-lines' ? -8 : 2));
  }
}

/** Draw on each engraved system in score coordinates. The same paths go to screen and PDF. */
export function engraveStaffSymbols(
  svgs: SVGSVGElement[],
  tune: TuneObject | null | undefined,
  result: AbcRenderResult,
  project: ScoreProject,
  range?: MeasureRange,
) {
  if (!project.parts.some((p) => p.symbols?.length)) return;
  const length = (project.timeSignature[0] * 4) / project.timeSignature[1];
  const systems = readScoreSystems(svgs, tune, result, project, range);
  const tabNotes = new Map<SVGSVGElement, ReturnType<TuneObject['getSelectableArray']>>();
  if (project.parts.some((part) => part.symbols?.some((mark) => mark.tool === 'clef-tab'))) {
    for (const note of tune?.getSelectableArray() ?? []) {
      const svg = (note.svgEl as SVGElement | undefined)?.ownerSVGElement;
      if (!svg) continue;
      const notes = tabNotes.get(svg);
      if (notes) notes.push(note);
      else tabNotes.set(svg, [note]);
    }
  }
  for (const [index, system] of systems.entries()) {
    const svg = system.svg;
    svg.querySelector('.coro-staff-symbols')?.remove();
    const group = element(svg, 'g', { class: 'coro-staff-symbols', 'pointer-events': 'none' });
    const staffs = [...svg.querySelectorAll<SVGGElement>('.abcjs-staff')];
    let lyrics: DOMRect[] | undefined;
    const start = (system.firstBar - 1) * length,
      stop = system.lastBar * length;
    systemStaffMap(tune, result, index).forEach((map, i) => {
      const part = project.parts.find((p) => p.id === map.partId);
      const staff = staffs[i];
      if (!staff || !part?.symbols?.length) return;
      staff.querySelector('.coro-tab-labels')?.remove();
      staff.querySelectorAll('[data-tab-sixth]').forEach((line) => line.remove());
      if (part.symbols.some((mark) => mark.staff === map.staffNumber && mark.tool === 'clef-tab'))
        engraveGuitarTab(system, staff, part, map, result, tabNotes.get(svg) ?? [], length);
      const box = staff.getBBox();
      const seen = new Map<string, number>();
      const slideSlope = (m: StaffSymbol) => {
        if (m.endBeat === undefined) return 0;
        const pitchAt = (beat: number) =>
          part.notes.find(
            (n) => (n.staff ?? 1) === m.staff && n.midi !== null && Math.abs(n.start - beat) < 1e-5,
          )?.midi;
        const a = pitchAt(m.beat),
          b = pitchAt(m.endBeat);
        return a == null || b == null ? -6 : Math.max(-18, Math.min(18, (a - b) * 2));
      };
      for (const m of part.symbols) {
        const tool = lookupSymbol(m.tool);
        if (
          !tool ||
          tool.group === 'key-signatures' ||
          tool.group === 'clefs' ||
          m.staff !== map.staffNumber ||
          m.beat >= stop ||
          (m.endBeat !== undefined ? m.endBeat <= start : m.beat < start)
        )
          continue;
        const beat = Math.max(start, m.beat),
          x = xAt(system, beat, length);
        const end = m.endBeat === undefined ? x : xAt(system, Math.min(stop, m.endBeat), length);
        const below = ['dynamics', 'pedal-lines'].includes(tool.group);
        const lane = below ? 'below' : 'above';
        const previous = seen.get(lane + beat) ?? 0;
        let y = below ? box.y + box.height + 24 + previous * 17 : box.y - 14 - previous * 19;
        if (!previous && (m.tool === 'crescendo' || m.tool === 'diminuendo')) {
          // ABC puts each lyric at a different depth to clear the lowest notes.
          // Reserve the aperture plus a little air above syllables in this span.
          lyrics ??= [...svg.querySelectorAll<SVGTextElement>('text[data-name="lyric"]')].map(
            (text) => text.getBBox(),
          );
          for (const word of lyrics) {
            if (word.x > end || word.x + word.width < x || word.y < box.y + box.height) continue;
            y = Math.max(box.y + box.height + 10, Math.min(y, word.y - 6.5));
          }
        }
        seen.set(lane + beat, previous + 1);
        const g = element(group, 'g', {
          'data-coro-symbol': tool.id,
          'data-symbol-owner': part.id,
          'data-symbol-beat': m.beat,
          'data-symbol-staff': m.staff,
          'aria-label': m.text || tool.label,
          role: 'img',
        });
        const span = (m.endBeat ?? m.beat) - m.beat;
        const from = span > 0 ? (beat - m.beat) / span : 0;
        const to = span > 0 ? (Math.min(m.endBeat!, stop) - m.beat) / span : 1;
        ink(
          g,
          m,
          x,
          Math.max(x + 3, end),
          y,
          m.beat >= start,
          m.endBeat === undefined || m.endBeat <= stop,
          from,
          to,
          tool.group === 'glissando' ? slideSlope(m) * (to - from) : 0,
        );
      }
    });
  }
}
