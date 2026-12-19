import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

type Point = { clientX: number; clientY: number };

// Keep 75% as a stop for existing readers. Both toolbars and pointer zoom
// use this same ladder, so zooming back in retraces the same steps.
const zoomSteps = [50, 60, 70, 75, 80, 90, 100, 110, 120, 130, 140, 150];
export const MIN_ZOOM = zoomSteps[0];
export const MAX_ZOOM = zoomSteps[zoomSteps.length - 1];
export function nextScoreZoom(zoom: number, step: -1 | 0 | 1) {
  return step === 0 ? 100 : zoomSteps[zoomSteps.indexOf(zoom) + step] ?? zoom;
}

/** A long score has many independently fitted SVGs. Keep the same point in
 * the visible system under the magnifier (or the centre of the viewport). */
export function useScoreZoom(scrollRef: RefObject<HTMLDivElement | null>) {
  const [zoom, setZoom] = useState(100);
  const anchor = useRef<{ node: Element; x: number; y: number; fx: number; fy: number;
    top?: number; left?: number } | undefined>(undefined);
  const changeZoom = (step: -1 | 0 | 1, point?: Point) => {
    const next = nextScoreZoom(zoom, step);
    if (next === zoom) return;
    const scroll = scrollRef.current;
    if (scroll) {
      const pane = scroll.getBoundingClientRect();
      const x = point?.clientX ?? pane.left + scroll.clientWidth / 2;
      const y = point?.clientY ?? pane.top + scroll.clientHeight / 2;
      // At the last line the browser may clamp the scroll offset on zoom out.
      // Keep the original reference until a scroll or a new pointer changes it.
      const prior = anchor.current;
      if (prior?.node.isConnected && prior.top === scroll.scrollTop && prior.left === scroll.scrollLeft &&
          prior.x === x && prior.y === y) {
        setZoom(next);
        return;
      }
      anchor.current = undefined;
      const node = Array.from(scroll.querySelectorAll('.notation > div > svg')).find(svg => {
        const box = svg.getBoundingClientRect();
        return box.top <= y && y <= box.bottom;
      }) ?? scroll.querySelector('.notation');
      const r = node?.getBoundingClientRect();
      if (node && r?.width && r.height) {
        anchor.current = { node, x, y, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
      }
    }
    setZoom(next);
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    const scroll = scrollRef.current;
    if (!scroll || !a?.node.isConnected) return;
    const r = a.node.getBoundingClientRect();
    scroll.scrollBy({
      left: r.left + a.fx * r.width - a.x,
      top: r.top + a.fy * r.height - a.y,
      behavior: 'instant',
    });
    a.top = scroll.scrollTop;
    a.left = scroll.scrollLeft;
    if (zoom === 100) anchor.current = undefined;
  }, [zoom, scrollRef]);
  return { zoom, changeZoom };
}
