import { ArrowsLeftRight } from '@phosphor-icons/react';
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import type { Selection } from '../lib/editor';
import { DurationGlyph, scoreDurations } from './ScoreEntryPalette';
import { chordHeadSelector } from './scoreChordHeads';
import './score-note-wheel.css';

export interface NoteWheelTarget extends Selection {
  beat?: number;
  focusControls?: boolean;
}

interface Props {
  target: NoteWheelTarget;
  scrollRef: RefObject<HTMLDivElement | null>;
  rest: boolean;
  duration: number;
  previewing: boolean;
  onDuration: (duration: number) => void;
  onDot: () => void;
  onToggleRest: () => void;
  onDismiss: () => void;
}

const unmodified = (event: KeyboardEvent) => !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

function noteInk(glyph: SVGElement, noteId: string) {
  return glyph.querySelector<SVGElement>(chordHeadSelector(noteId)) ??
    glyph.querySelector<SVGElement>('[data-tab-fret], .abcjs-notehead, [data-name^="noteheads"], [data-name^="rests"]') ?? glyph;
}

function findGlyph(scroll: HTMLElement, target: NoteWheelTarget) {
  const samePart = `[data-part-id="${CSS.escape(target.partId)}"]`;
  const idAttribute = target.writtenRest ? 'data-written-rest-id' : 'data-note-id';
  const exact = `${samePart}[${idAttribute}="${CSS.escape(target.noteId)}"]`;
  const glyphs = [...scroll.querySelectorAll<SVGElement>(`${exact}, ${samePart}:has(${chordHeadSelector(target.noteId)})`)];
  if (!glyphs.length) {
    for (const glyph of scroll.querySelectorAll<SVGElement>(`${samePart}[data-note-ids]`)) {
      if ((JSON.parse(glyph.dataset.noteIds!) as string[]).includes(target.noteId)) glyphs.push(glyph);
    }
  }
  const beat = target.beat;
  if (beat === undefined) return glyphs[0];
  return glyphs.find(glyph => {
    const start = Number(glyph.dataset.playbackStart ?? glyph.dataset.start);
    const end = Number(glyph.dataset.playbackEnd ?? glyph.dataset.end);
    return beat >= start - 1e-6 && beat < end - 1e-6;
  }) ?? glyphs[0];
}

const wheelPositions = [...scoreDurations, null].map((_, index, values) => {
  const angle = index * 2 * Math.PI / values.length;
  return { left: `${50 + Math.sin(angle) * 37}%`, top: `${50 - Math.cos(angle) * 37}%` };
});

export default function ScoreNoteWheel({
  target, scrollRef, rest, duration, previewing, onDuration, onDot, onToggleRest, onDismiss,
}: Props) {
  const wheelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const wheel = wheelRef.current;
    const scroll = scrollRef.current;
    const notation = scroll?.querySelector('.notation');
    if (!wheel || !scroll || !notation || !wheel.offsetParent) return;
    const parent = wheel.offsetParent;
    let glyph: SVGElement | undefined;
    let frame = 0;
    let focusControls = target.focusControls;
    let revealed = false;
    const update = () => {
      if (!glyph?.isConnected) glyph = findGlyph(scroll, target);
      const r = glyph && noteInk(glyph, target.noteId).getBoundingClientRect();
      const pane = scroll.getBoundingClientRect();
      const origin = parent.getBoundingClientRect();
      const margin = 4;
      const left = Math.max(0, pane.left + scroll.clientLeft) + margin;
      const top = Math.max(0, pane.top + scroll.clientTop) + margin;
      const right = Math.min(window.innerWidth, pane.left + scroll.clientLeft + scroll.clientWidth) - margin;
      const bottom = Math.min(window.innerHeight, pane.top + scroll.clientTop + scroll.clientHeight) - margin;
      const size = wheel.offsetWidth;
      const x = r ? r.left + r.width / 2 : -1;
      const y = r ? r.top + r.height / 2 : -1;
      if (!r || x < left || x > right || y < top || y > bottom || right - left < size || bottom - top < size) {
        delete wheel.dataset.positioned;
        if (r && focusControls && !revealed) {
          revealed = true;
          scroll.scrollBy({
            left: x < left || x > right ? x - (left + right) / 2 : 0,
            top: y < top || y > bottom ? y - (top + bottom) / 2 : 0,
            behavior: 'instant',
          });
        }
        return;
      }

      const gap = 8;
      const limit = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
      const centeredX = limit(x - size / 2, left, right - size);
      const centeredY = limit(y - size / 2, top, bottom - size);
      let wheelX = centeredX;
      let wheelY: number;
      if (r.top - gap - size >= top) wheelY = r.top - gap - size;
      else if (r.bottom + gap + size <= bottom) wheelY = r.bottom + gap;
      else if (r.left - gap - size >= left) { wheelX = r.left - gap - size; wheelY = centeredY; }
      else if (r.right + gap + size <= right) { wheelX = r.right + gap; wheelY = centeredY; }
      else wheelY = limit(y + gap, top, bottom - size);

      wheel.style.left = `${wheelX - origin.left}px`;
      wheel.style.top = `${wheelY - origin.top}px`;
      wheel.dataset.positioned = 'true';
      if (focusControls) {
        focusControls = false;
        (wheel.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
          wheel.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };

    update();
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll);
    resize.observe(notation);
    const redraw = new MutationObserver(() => { glyph = undefined; schedule(); });
    redraw.observe(notation, { childList: true, subtree: true, attributeFilter: ['viewBox'] });
    const outside = (event: PointerEvent) => {
      // A touch drag that scrolls the paper ends with pointercancel, so it can follow the glyph.
      const activation = event.pointerType === 'touch' ? event.type === 'pointerup' : event.type === 'pointerdown';
      if (activation && event.target instanceof Node && !wheel.contains(event.target)) onDismiss();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('pointerup', outside, true);
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      redraw.disconnect();
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('pointerup', outside, true);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [target, scrollRef, onDismiss]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!direction || !unmodified(event)) return;
    const controls = [...event.currentTarget.querySelectorAll('button')];
    const index = controls.indexOf(event.target as HTMLButtonElement);
    event.preventDefault();
    event.stopPropagation();
    controls[(index + direction + controls.length) % controls.length]?.focus();
  };

  const kind = rest ? '休止符' : '音符';
  const toggleLabel = rest ? '恢复为音符' : '转为休止符';
  const dotted = scoreDurations.some(({ value }) => value * 1.5 === duration);
  return (
    <div className="score-note-wheel" ref={wheelRef} role="group" aria-label={`${kind}快捷轮盘`}
      inert={previewing} onKeyDown={onKeyDown}>
      {scoreDurations.map(({ name, value, note, rest: restGlyph }, index) => (
        <button key={value} type="button" className="note-wheel-key" style={wheelPositions[index]}
          aria-label={`改为${name}${kind}`} aria-pressed={duration === value}
          aria-keyshortcuts={`${rest ? 'Shift+' : ''}${index + 1}`}
          title={`${name}${kind}（${rest ? '⇧' : ''}${index + 1}）`} onClick={() => onDuration(value)}>
          <DurationGlyph symbol={rest ? restGlyph : note} staffLine={rest && index < 2} />
          <span className="note-wheel-shortcut" aria-hidden="true">{rest ? '⇧' : ''}{index + 1}</span>
        </button>
      ))}
      <button type="button" className="note-wheel-key" style={wheelPositions[7]}
        aria-label="附点" aria-pressed={dotted} aria-keyshortcuts="." title="附点（.）" onClick={onDot}>
        <span className="note-wheel-dot" aria-hidden="true">•</span>
        <span className="note-wheel-shortcut" aria-hidden="true">.</span>
      </button>
      <button type="button" className="note-wheel-key note-wheel-toggle" aria-label={toggleLabel} aria-keyshortcuts="R"
        title={`${toggleLabel}（R）`} onClick={onToggleRest}>
        <ArrowsLeftRight size={16} aria-hidden="true" />
        {rest ? '音符' : '休止'}
      </button>
    </div>
  );
}
