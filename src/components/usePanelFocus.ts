import { useLayoutEffect } from 'react';

type Panel = 'parts' | 'inspector';
export function usePanelFocus(panel: Panel | undefined, setPanel: (panel: Panel | undefined) => void) {
  useLayoutEffect(() => {
    if (!panel) return;
    const shell = document.querySelector('.app-shell');
    const scrim = shell?.querySelector<HTMLElement>('.panel-scrim');
    const drawer = shell?.querySelector<HTMLElement>(panel === 'parts' ? '.parts-sidebar' : '.inspector');
    if (!shell || !drawer || !scrim) return;
    const close = shell.querySelector<HTMLButtonElement>(panel === 'parts' ? '.mobile-close' : '.inspector-mobile-close');
    const toggle = shell.querySelector<HTMLElement>(`[aria-controls="${drawer.id}"]`);
    const trigger = document.activeElement;
    if (!scrim.getClientRects().length) {
      // Desktop is non-modal: keep keyboard access to the score and transport.
      if (trigger === toggle) close?.focus({ preventScroll: true });
      const escape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented ||
          shell.querySelector('dialog[open], [popover]:popover-open, .score-note-wheel')) return;
        if (!drawer.contains(event.target as Node) && event.target !== toggle) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        setPanel(undefined);
        toggle?.focus({ preventScroll: true });
      };
      // The inspector's close button is removed before layout-effect cleanup.
      const restore = () => toggle?.focus({ preventScroll: true });
      close?.addEventListener('click', restore);
      document.addEventListener('keydown', escape, true);
      return () => {
        close?.removeEventListener('click', restore);
        document.removeEventListener('keydown', escape, true);
        // Don't steal focus if a click in the score or another tool dismissed us.
        if (drawer.contains(document.activeElement) && !shell.querySelector('dialog[open]')) {
          toggle?.focus({ preventScroll: true });
        }
      };
    }
    const oldRole = drawer.getAttribute('role');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    const background = Array.from(shell.children).filter((el): el is HTMLElement =>
      el instanceof HTMLElement && el !== drawer && el !== scrim && !el.matches('dialog,.toast') && !el.inert);
    background.forEach(el => { el.inert = true; });
    close?.focus({preventScroll:true});
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [popover]:popover-open')) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation(); setPanel(undefined); return;
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(drawer.querySelectorAll<HTMLElement>('button:not(:disabled),summary,select:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')).filter(el => el.getClientRects().length);
      const target = event.shiftKey ? controls.at(-1) : controls[0];
      if (target && document.activeElement === (event.shiftKey ? controls[0] : controls.at(-1))) {
        event.preventDefault(); target.focus();
      }
    };
    const onResize = () => { if (!scrim.getClientRects().length) setPanel(undefined); };
    document.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('resize', onResize);
      background.forEach(el => { el.inert = false; });
      if (oldRole) drawer.setAttribute('role',oldRole); else drawer.removeAttribute('role');
      drawer.removeAttribute('aria-modal');
      if (!document.querySelector('dialog[open]')) {
        const dest = trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected && trigger.getClientRects().length ? trigger : toggle;
        dest?.focus({preventScroll:true});
      }
    };
  }, [panel, setPanel]);
}
