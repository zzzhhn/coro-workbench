'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CaretDown, Check } from '@phosphor-icons/react';
import { createPortal } from 'react-dom';

import './GlideSelect.css';

export interface GlideSelectOption {
  value: string;
  label: ReactNode;
  tag?: string;
  disabled?: boolean;
}

export interface GlideSelectProps {
  field?: React.SelectHTMLAttributes<HTMLSelectElement>;
  options?: (string | GlideSelectOption)[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, option: GlideSelectOption) => void;
  placeholder?: string;
  showTags?: boolean;
  accentColor?: string;
  surfaceColor?: string;
  highlightColor?: string;
  textColor?: string;
  size?: 'sm' | 'md' | 'lg';
  radius?: number;
  menuWidth?: number;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  popDuration?: number;
  glideDuration?: number;
  rememberPosition?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

type Phase = 'closed' | 'open' | 'closing';

const SIZES: Record<string, { chip: number; row: number; font: number }> = {
  sm: { chip: 28, row: 26, font: 12 },
  md: { chip: 32, row: 30, font: 13 },
  lg: { chip: 44, row: 40, font: 14 }
};
const PAD = 4;
const GAP = 1;
const MENU_GAP = 6;
const DEFAULT_OPTIONS: (string | GlideSelectOption)[] = ['One', 'Two', 'Three'];

const norm = (o: string | GlideSelectOption): GlideSelectOption => (typeof o === 'string' ? { value: o, label: o } : o);
const textOf = (it: GlideSelectOption) => (typeof it.label === 'string' ? it.label : it.value);
const typeaheadIndex = (items: GlideSelectOption[], from: number, ch: string) => {
  const c = ch.toLowerCase();
  const n = items.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (!items[i].disabled && textOf(items[i]).toLowerCase().startsWith(c)) return i;
  }
  return from;
};

const GlideSelect: React.FC<GlideSelectProps> = ({
  field,
  options = DEFAULT_OPTIONS,
  value,
  defaultValue,
  onChange,
  placeholder = 'Select…',
  showTags = true,
  accentColor = '#f5f5f5',
  surfaceColor = '#27272a',
  highlightColor = '#3f3f46',
  textColor = '#f5f5f5',
  size = 'md',
  radius = 10,
  menuWidth = 176,
  placement = 'bottom',
  align = 'left',
  popDuration = 180,
  glideDuration = 220,
  rememberPosition = true,
  disabled = false,
  ariaLabel = 'Select',
  className = ''
}) => {
  const selectRef = useRef<HTMLSelectElement>(null);
  const [fieldLabel, setFieldLabel] = useState('');
  const [rows, setRows] = useState<GlideSelectOption[]>([]);
  const items = field ? rows : options.map(norm);
  const [inner, setInner] = useState(defaultValue ?? '');
  const current = value ?? inner;
  const selected = items.findIndex(it => it.value === current);
  const [phase, setPhase] = useState<Phase>('closed');
  const [active, setActive] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const instant = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrub = useRef<{ id: number; top: number } | null>(null);
  const id = useId();
  const S = SIZES[size] ?? SIZES.md;
  const step = S.row + GAP;
  const popOut = Math.round((popDuration * 2) / 3);

  useLayoutEffect(() => {
    if (phase !== 'open') return;
    const el = menuRef.current;
    const root = selectRef.current ?? rootRef.current;
    if (!el || !root) return;
    const position = () => {
      const r = root.getBoundingClientRect();
      const edge = 6;
      const dialog = root.closest('dialog');
      const bounds = dialog?.getBoundingClientRect();
      if (r.bottom <= (bounds?.top ?? 0) || r.top >= (bounds?.bottom ?? innerHeight)) {
        close('instant');
        return;
      }
      const below = Math.max(0, innerHeight - r.bottom - MENU_GAP - edge);
      const above = Math.max(0, r.top - MENU_GAP - edge);
      const need = items.length * step + PAD * 2;
      const top = placement === 'bottom' ? (need > below && above > below) : (need <= above || above > below);
      const width = Math.min(field ? Math.max(r.width, menuWidth, Math.min(root.scrollWidth, 480)) : menuWidth, innerWidth - 2 * edge);
      el.dataset.side = top ? 'top' : 'bottom';
      el.style.transformOrigin = (top ? 'bottom ' : 'top ') + align;
      Object.assign(el.style, { position: 'fixed', minWidth: '0', width: `${width}px`,
        left: `${Math.max(edge, Math.min(innerWidth - edge - width, align === 'right' ? r.right - width : r.left))}px`,
        right: 'auto', top: top ? 'auto' : `${r.bottom + MENU_GAP}px`, bottom: top ? `${innerHeight - r.top + MENU_GAP}px` : 'auto',
        maxHeight: `${Math.min(340, top ? above : below)}px`, overflowY: 'auto', overscrollBehavior: 'contain' });
    };
    position();
    // Set the opening edge before the first style calculation in the top layer.
    if (el.showPopover && !el.matches(':popover-open')) el.showPopover();
    if (selected > 0 && el.scrollHeight > el.clientHeight) el.scrollTop = selected * step - (el.clientHeight - step) / 2;
    el.dataset.state = 'closed';
    void el.offsetHeight;
    el.dataset.state = 'open';
    const p = pillRef.current;
    if (p) {
      p.style.transition = 'none';
      p.style.transform = `translateY(${Math.max(0, selected) * step}px)`;
      p.style.opacity = '0';
      void p.offsetHeight;
      p.style.transition = '';
    }
    const follow = (e: Event) => { if (!(e.target instanceof Node) || !el.contains(e.target)) position(); };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', position);
    return () => { window.removeEventListener('scroll', follow, true); window.removeEventListener('resize', position); };
  }, [phase, items.length, align, placement, menuWidth, step]);

  useLayoutEffect(() => {
    const p = pillRef.current;
    if (!p || phase !== 'open') return;
    if (active === null) {
      p.style.opacity = '0';
      return;
    }
    const jump = instant.current || p.style.opacity !== '1';
    p.style.transitionDuration = jump ? '0ms, 150ms' : '';
    p.style.transform = `translateY(${active * step}px)`;
    p.style.opacity = '1';
    instant.current = false;
  }, [active, phase, step]);

  const open = (viaKey: boolean) => {
    if (disabled) return;
    clearTimeout(closeTimer.current);
    instant.current = true;
    setActive(selected >= 0 ? selected : viaKey ? 0 : null);
    setPhase('open');
  };
  const close = (mode: 'instant' | 'pop') => {
    setActive(null);
    clearTimeout(closeTimer.current);
    const el = menuRef.current;
    if (mode === 'instant' || !el) {
      setPhase('closed');
      return;
    }
    el.style.transitionDuration = '';
    el.dataset.state = 'closed';
    setPhase('closing');
    closeTimer.current = setTimeout(() => setPhase('closed'), popOut + 20);
  };
  const pick = (i: number, viaKey: boolean) => {
    const it = items[i];
    if (it?.disabled) return;
    if (!it) {
      close('instant');
      return;
    }
    if (it.value !== current) {
      if (value === undefined) setInner(it.value);
      const node = selectRef.current;
      if (node) {
        const option = node.options[i];
        if (option?.value === it.value && !option.matches(':disabled') && !node.matches(':disabled')) {
          node.selectedIndex = i;
          node.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else onChange?.(it.value, it);
      if (!viaKey && rootRef.current) rootRef.current.dataset.swap = '';
    }
    close('instant');
    if (!field) triggerRef.current?.focus({ preventScroll: true });
  };

  const onTriggerKey = (e: React.KeyboardEvent<HTMLElement>) => {
    e.stopPropagation();
    const k = e.key;
    const n = items.length;
    const cur = active ?? Math.max(0, selected);
    if (phase !== 'open') {
      if (k === 'Enter' || k === ' ' || k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        if (field) openField(); else open(true);
      }
      return;
    }
    const go = (i: number) => {
      e.preventDefault();
      instant.current = true;
      let index = Math.min(n - 1, Math.max(0, i));
      const direction = k === 'Home' || k === 'ArrowDown' ? 1 : -1;
      while (items[index]?.disabled) index += direction;
      if (!items[index]) return;
      setActive(index);
      menuRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    if (k === 'ArrowDown' || k === 'ArrowUp') go(active === null ? cur : cur + (k === 'ArrowDown' ? 1 : -1));
    else if (k === 'Home' || k === 'End') go(k === 'Home' ? 0 : n - 1);
    else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      pick(cur, true);
    } else if (k === 'Escape' || k === 'Tab') {
      if (k === 'Escape') e.preventDefault();
      close('instant');
    } else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) go(typeaheadIndex(items, cur, k));
  };

  useEffect(() => {
    if (phase === 'closed') return undefined;
    const onDown = (e: PointerEvent) => {
      if (!(selectRef.current ?? rootRef.current)?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) close('pop');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  useEffect(() => {
    if (disabled && phase !== 'closed') close('instant');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const rowAt = (y: number) => {
    const s = scrub.current;
    if (!s) return null;
    const top = menuRef.current?.querySelector('.glide-select__list')?.getBoundingClientRect().top ?? s.top;
    const i = Math.floor((y - top) / step);
    return i >= 0 && i < items.length ? i : null;
  };
  const onListDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrub.current || e.button !== 0 || e.pointerType === 'touch') return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    scrub.current = { id: e.pointerId, top: e.currentTarget.getBoundingClientRect().top };
    instant.current = true;
    setActive(rowAt(e.clientY));
  };
  const onListMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // Scrolling a list under a stationary pointer fires pointerover. Only
    // genuine movement may take the active pitch away from the keyboard.
    if (!scrub.current) {
      if (e.pointerType === 'touch') return;
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
      if (row) {
        const i = Number(row.dataset.index);
        if (!items[i]?.disabled && i !== active) setActive(i);
      }
      return;
    }
    if (scrub.current.id !== e.pointerId) return;
    const i = rowAt(e.clientY);
    if (i !== active) setActive(i !== null && items[i]?.disabled ? null : i);
  };
  const onListUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrub.current || scrub.current.id !== e.pointerId) return;
    const i = e.type === 'pointerup' ? rowAt(e.clientY) : null;
    scrub.current = null;
    if (i !== null) pick(i, false);
    else if (!rememberPosition) setActive(null);
  };
  // Read the live options only on open. Native selection remains the form value
  // and the system picker remains available to touch users.
  const openField = () => {
    const node = selectRef.current;
    if (!node || node.matches(':disabled')) return;
    const next = Array.from(node.options, option => ({
      value: option.value, label: option.label, disabled: option.matches(':disabled'),
      tag: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : undefined,
    }));
    if (!next.length) return;
    const label = node.labels?.[0];
    const caption = label && Array.from(label.childNodes).find(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
    setFieldLabel(node.getAttribute('aria-label') || caption?.textContent?.trim() || ariaLabel);
    setRows(next);
    clearTimeout(closeTimer.current);
    instant.current = true;
    const index = next.findIndex(item => !item.disabled);
    setActive(next[node.selectedIndex]?.disabled ? (index < 0 ? null : index) : node.selectedIndex);
    setPhase('open');
  };

  const styleVars = {
    '--gs-accent': accentColor,
    '--gs-surface': surfaceColor,
    '--gs-highlight': highlightColor,
    '--gs-text': textColor,
    '--gs-radius': `${radius}px`,
    '--gs-inner-radius': `${Math.max(3, radius - 4)}px`,
    '--gs-chip': `${S.chip}px`,
    '--gs-row': `${S.row}px`,
    '--gs-font': `${S.font}px`,
    '--gs-menu-w': `${menuWidth}px`,
    '--gs-pop': `${popDuration}ms`,
    '--gs-pop-out': `${popOut}ms`,
    '--gs-glide': `${glideDuration}ms`,
  } as CSSProperties;
  return <>
    {field ? <select {...field} ref={selectRef}
      className={`coro-select ${field.className ?? ''}`}
      aria-expanded={phase === 'open'}
      aria-controls={phase === 'open' ? `${id}-list` : field['aria-controls']}
      aria-activedescendant={active !== null ? `${id}-${active}` : undefined}
      onMouseDown={event => {
        if (event.button !== 0 || matchMedia('(pointer: coarse)').matches) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        if (phase === 'open') close('instant'); else openField();
      }}
      onBlur={() => close('instant')}
      onKeyDown={onTriggerKey}
    /> : <div
      ref={rootRef}
      className={`glide-select${className ? ` ${className}` : ''}`}
      data-size={size}
      data-disabled={disabled ? '' : undefined}
      style={styleVars}
      onAnimationEnd={e => {
        if (e.animationName === 'gs-swap' && rootRef.current) delete rootRef.current.dataset.swap;
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={phase === 'open'}
        aria-controls={phase === 'open' ? `${id}-list` : undefined}
        aria-activedescendant={active !== null ? `${id}-${active}` : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        className="glide-select__trigger"
        onMouseDown={e => e.preventDefault()}
        onClick={e => {
          e.currentTarget.focus({ preventScroll: true });
          if (phase === 'open') close('pop');
          else open(false);
        }}
        onBlur={() => { if (phase === 'open') close('instant'); }}
        onKeyDown={onTriggerKey}
      >
        <span className="glide-select__label" key={current} data-empty={selected < 0 ? '' : undefined}>
          {selected >= 0 ? items[selected].label : placeholder}
        </span>
        <span className="glide-select__chevron" aria-hidden="true">
          <CaretDown size={12} weight="bold" />
        </span>
      </button>
    </div>}
      {phase !== 'closed' ? createPortal(
        <div ref={menuRef} popover="manual" onMouseDown={e => e.preventDefault()}
          className="glide-select__menu part-scope-menu" style={styleVars} data-state="open" data-align={align}>
          <div onMouseDown={e => e.preventDefault()}
            id={`${id}-list`}
            role="listbox"
            aria-label={field ? fieldLabel : ariaLabel}
            className="glide-select__list"
            data-live={active !== null ? '' : undefined}
            onPointerLeave={() => {
              if (!scrub.current && !rememberPosition) setActive(null);
            }}
            onPointerDown={onListDown}
            onPointerMove={onListMove}
            onPointerUp={onListUp}
            onPointerCancel={onListUp}
            onLostPointerCapture={onListUp}
          >
            <span ref={pillRef} className="glide-select__pill" aria-hidden="true" />
            {items.map((it, i) => (
              <div
                key={it.value}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === selected}
                aria-disabled={it.disabled || undefined}
                title={textOf(it)}
                data-index={i}
                className="glide-select__option"
                onClick={() => pick(i, false)}
              >
                <span className="glide-select__name">{it.label}</span>
                {showTags && it.tag ? <span className="glide-select__tag">{it.tag}</span> : null}
                <span className="glide-select__check" data-on={i === selected ? '' : undefined} aria-hidden="true">
                  <Check size={13} weight="bold" />
                </span>
              </div>
            ))}
          </div>
        </div>, (selectRef.current ?? rootRef.current)?.closest('dialog[open], [popover], .desk-palettes') ?? document.body
      ) : null}
  </>;
};

export function FieldSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <GlideSelect field={props} value={String(props.value ?? '')} disabled={props.disabled}
    ariaLabel={props['aria-label'] ?? '选项'} radius={8} menuWidth={224}
    accentColor="var(--accent)" surfaceColor="var(--panel)" highlightColor="var(--selection-bg)" textColor="var(--ink)" />;
}

export default GlideSelect;
