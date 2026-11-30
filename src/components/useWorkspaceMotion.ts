import { useLayoutEffect, useRef } from 'react';
import type { WorkspaceState } from '../lib/storage';

export function useWorkspaceMotion(mode: 'workbench' | 'practice', active: WorkspaceState['active'], sourceId: string) {
  const previous = useRef({ mode, active, sourceId });

  useLayoutEffect(() => {
    const modeChanged = previous.current.mode !== mode;
    const documentChanged = previous.current.active !== active || previous.current.sourceId !== sourceId;
    previous.current = { mode, active, sourceId };
    if (!modeChanged && !documentChanged) return;

    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const shell = document.querySelector('.app-shell[data-workspace-mode]');
    if (preference.matches || !shell) return;

    const target = modeChanged && mode === 'practice'
      ? shell.querySelector('.practice-banner > div:first-child')
      : shell.querySelector('.header-project > span');
    const status = shell.querySelector('.score-status > div:first-child');
    const style = window.getComputedStyle(shell);
    const duration = Number.parseFloat(style.getPropertyValue('--motion-standard'));
    const easing = style.getPropertyValue('--motion-out').trim();
    if (!Number.isFinite(duration)) return;
    const animations = [target, status].flatMap((element) => element?.animate
      ? [element.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration, easing })]
      : []);
    const cancel = () => animations.forEach((animation) => animation.cancel());
    preference.addEventListener('change', cancel);
    return () => {
      preference.removeEventListener('change', cancel);
      cancel();
    };
  }, [mode, active, sourceId]);
}
