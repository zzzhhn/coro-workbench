import type { TuneObject } from 'abcjs';
import type { ScoreProject, AbcRenderResult } from '../lib/types';
import type { ListeningMark } from '../lib/listeningMarks';
import { systemStaffMap } from '../lib/engraving';
import { scorePlayhead, type ScoreSystem } from '../lib/scorePlayhead';

/** A point on a silent staff has the same x coordinate as the moving cursor.
 * Use the engraving's actual voice map, including suppressed/extra staves. */
export function drawListeningPins(
  marks: ListeningMark[],
  systems: ScoreSystem[],
  project: ScoreProject,
  tune: TuneObject | null,
  result: AbcRenderResult,
) {
  const boxes = new Map<ScoreSystem, { part: string; y: number; height: number }[]>();
  const pins: SVGElement[] = [];
  for (const { id, point } of marks) {
    const hit = scorePlayhead(systems, point.beat, project);
    if (!hit) continue;
    const { system, x } = hit;
    if (!boxes.has(system)) {
      const index = result.systemMeasures?.indexOf(system.firstBar) ?? systems.indexOf(system);
      const owners = systemStaffMap(tune, result, index).flatMap((staff) =>
        staff.voiceIds.map(() => staff.partId),
      );
      const staves = system.svg.querySelectorAll<SVGGElement>('g.abcjs-staff');
      boxes.set(
        system,
        [...staves].map((g) => {
          const voice = Number(/\babcjs-v(\d+)/.exec(g.getAttribute('class') ?? '')?.[1]);
          const { y, height } = g.getBBox();
          return { part: owners[voice], y, height };
        }),
      );
    }
    for (const { y, height, part } of boxes.get(system)!) {
      if (!point.partIds.includes(part)) continue;
      const pin = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      pin.classList.add('listening-pin');
      pin.setAttribute('aria-hidden', 'true');
      pin.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
      pin.setAttribute('d', 'M-7 -14H7L0 -4Z M-1.6 -4H1.6V' + (height + 4) + 'H-1.6Z');
      pin.dataset.mark = id;
      pin.dataset.staff = part;
      pin.dataset.section = point.section;
      system.svg.prepend(pin);
      pins.push(pin);
    }
  }
  return () => pins.forEach((pin) => pin.remove());
}
