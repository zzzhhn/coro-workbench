import { useRef, type MouseEvent, type PointerEvent } from 'react';
import type { PaperTool } from './ScoreEntryPalette';

export function usePaperPointer(tool: PaperTool, onZoom: (direction: -1 | 1, event: MouseEvent) => void) {
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number }>(undefined);

  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 || !event.isPrimary || (tool !== 'pan' && tool !== 'zoom')) return;
      const scroll = event.currentTarget;
      // Leave the browser's native scrollbar controls operable.
      if (event.target === scroll) return;
      event.stopPropagation();
      if (tool !== 'pan') return;
      event.preventDefault();
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: scroll.scrollLeft,
        top: scroll.scrollTop,
      };
      scroll.setPointerCapture(event.pointerId);
    },

    onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current;
      if (tool !== 'pan' || start?.id !== event.pointerId) return;
      event.stopPropagation();
      const scroll = event.currentTarget;
      scroll.scrollLeft = start.left + start.x - event.clientX;
      scroll.scrollTop = start.top + start.y - event.clientY;
    },

    onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
      if (drag.current?.id === event.pointerId) drag.current = undefined;
    },

    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (tool !== 'pan' && tool !== 'zoom') return;
      event.stopPropagation();
      if (tool === 'zoom' && event.target !== event.currentTarget) onZoom(event.shiftKey ? -1 : 1, event);
    },
  };
}
