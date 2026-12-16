import { mountVersionSwitch } from './versionSwitch';
import './portableVersions.css';

// Portable listening sheets already know how to align their audio and ratings.
// Only upgrade the version picker: delegate to the original buttons on commit.
function enhance() {
  const original = document.getElementById('versions');
  if (!original) return;
  const container = document.createElement('div');
  container.className = 'coro-listening-versions';
  original.after(container);
  const control = mountVersionSwitch(container);
  const refresh = () => {
    const buttons = Array.from(original.children);
    const selected = buttons.findIndex(el => el.getAttribute('aria-pressed') === 'true');
    if (selected < 0 || buttons.some(el => !(el instanceof HTMLButtonElement) || el.disabled || !el.textContent?.trim())) {
      original.removeAttribute('data-coro-replaced');
      container.hidden = true;
      return;
    }
    container.hidden = false;
    original.setAttribute('data-coro-replaced', '');
    control.update(buttons.map((el, i) => ({ value: String(i), label: el.textContent!.trim() })),
      String(selected), id => (original.children[Number(id)] as HTMLButtonElement | undefined)?.click());
  };
  new MutationObserver(refresh).observe(original, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
  refresh();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', enhance, { once: true });
else enhance();
