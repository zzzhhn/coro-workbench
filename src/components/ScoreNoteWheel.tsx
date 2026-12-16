import { ArrowBendUpLeft, ArrowsLeftRight, X } from '@phosphor-icons/react';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import type { Selection } from '../lib/editor';
import { writtenDotCount, type Accidental } from '../lib/noteInput';
import type { NoteArticulation, NoteOrnament } from '../lib/types';
import { DurationGlyph, scoreDurations } from './ScoreEntryPalette';
import { chordHeadSelector } from './scoreChordHeads';
import './score-note-wheel.css';

export interface NoteWheelTarget extends Selection {
  beat?: number;
  focusControls?: boolean;
}

interface Props {
  ref?: Ref<NoteWheelHandle>;
  target: NoteWheelTarget;
  scrollRef: RefObject<HTMLDivElement | null>;
  rest: boolean;
  duration: number;
  previewing: boolean;
  pitchedStaff: boolean;
  articulation?: NoteArticulation;
  ornament?: NoteOrnament;
  accidental?: Accidental | 'key';
  fermata: boolean;
  arpeggio?: 'up' | 'down';
  canArpeggiate: boolean;
  canTie: boolean;
  canSlur: boolean;
  tied: boolean;
  slurred: boolean;
  onDuration: (duration: number) => void;
  onDots: (count: DotCount) => void;
  onArticulation: (value?: NoteArticulation) => void;
  onOrnament: (value?: NoteOrnament) => void;
  graceEdit?: { label:string; onClick:()=>void };
  onAccidental: (value: Accidental | 'key') => void;
  onFermata: () => void;
  onArpeggio: (value?: 'up' | 'down') => void;
  onTie: () => void;
  onSlur: () => void;
  onToggleRest: () => void;
  onDismiss: () => void;
}

export interface NoteWheelHandle {
  openCategory: (shortcut: number) => boolean;
  back: () => boolean;
}

interface WheelOption {
  key: string;
  label: string;
  icon: ReactNode;
  caption?: string;
  shortcut?: string;
  keys?: string;
  pressed?: boolean;
  onClick: () => void;
}

interface WheelCategory extends WheelOption {
  number: number;
  choices: WheelOption[];
}

type DotCount = 0 | 1 | 2 | 3;
type SymbolChoice<T> = readonly [value: T, label: string, glyph: string];

const accidentalChoices: readonly SymbolChoice<Accidental | 'key'>[] = [
  ['key', '随调号', '–'], ['sharp', '升号', '\ue262'], ['flat', '降号', '\ue260'],
  ['natural', '还原号', '\ue261'], ['double-sharp', '重升号', '\ue263'], ['double-flat', '重降号', '\ue264'],
];
const articulationChoices: readonly SymbolChoice<NoteArticulation | undefined>[] = [
  [undefined, '普通', '–'], ['staccato', '跳音', '\ue4a2'], ['accent', '重音', '\ue4a0'],
  ['tenuto', '保持音', '\ue4a4'], ['marcato', '强重音', '\ue4ac'],
];
const ornamentChoices: readonly SymbolChoice<NoteOrnament | undefined>[] = [
  [undefined, '无装饰音', '–'], ['trill', '颤音', '\ue566'], ['upper-mordent', '上波音', '\ue56c'],
  ['lower-mordent', '下波音', '\ue56d'], ['turn', '回音', '\ue567'], ['inverted-turn', '逆回音', '\ue568'],
];
const dotChoices: readonly SymbolChoice<DotCount>[] = [
  [0, '无附点', '–'], [1, '单附点', '•'], [2, '双附点', '••'], [3, '三附点', '•••'],
];

const glyph = (value: string) => <span className="note-wheel-glyph">{value}</span>;
const glyphPair = (first: string, second: string) => <span className="note-wheel-glyph-pair">{glyph(first)}{glyph(second)}</span>;

function markOptions<T>(items: readonly SymbolChoice<T>[], selected: T, onSelect: (value: T) => void): WheelOption[] {
  return items.map(([value, label, symbol]) => ({
    key: String(value), label, caption: label, icon: glyph(symbol), pressed: selected === value,
    onClick: () => onSelect(value),
  }));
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

function sectorGeometry(index: number, count: number) {
  const angle = index * 2 * Math.PI / count;
  const half = Math.PI / count - 0.026;
  const point = (radius: number, direction: number) => [
    50 + radius * Math.sin(direction), 50 - radius * Math.cos(direction),
  ];
  // Both edges are sampled so the hit area follows the curved segment, including at the rim.
  const outer = Array.from({ length: 15 }, (_, step) => point(49, angle - half + 2 * half * step / 14));
  const inner = Array.from({ length: 15 }, (_, step) => point(24, angle + half - 2 * half * step / 14));
  const points = [...outer, ...inner];
  const left = Math.min(...points.map(([x]) => x));
  const top = Math.min(...points.map(([, y]) => y));
  const width = Math.max(...points.map(([x]) => x)) - left;
  const height = Math.max(...points.map(([, y]) => y)) - top;
  const [labelX, labelY] = point(36.5, angle);
  const percent = (value: number) => `${value.toFixed(3)}%`;
  const x = (value: number) => percent((value - left) / width * 100);
  const y = (value: number) => percent((value - top) / height * 100);
  return {
    sector: {
      left: percent(left), top: percent(top), width: percent(width), height: percent(height),
      clipPath: `polygon(${points.map(([px, py]) => `${x(px)} ${y(py)}`).join(', ')})`,
    },
    label: { left: x(labelX), top: y(labelY) },
  };
}

function WheelSector({ option, index, count }: { option: WheelOption; index: number; count: number }) {
  const { sector, label } = sectorGeometry(index, count);
  return (
    <button type="button" className="note-wheel-sector" style={sector} data-wheel-key={option.key}
      aria-label={option.label} aria-pressed={option.pressed} aria-keyshortcuts={option.keys}
      title={option.shortcut ? `${option.label}（${option.shortcut}）` : option.label} onClick={option.onClick}>
      <span className="note-wheel-label" style={label} aria-hidden="true">
        {option.icon}
        {option.caption && <span className="note-wheel-caption">{option.caption}</span>}
        {option.shortcut && <span className="note-wheel-shortcut">{option.shortcut}</span>}
      </span>
    </button>
  );
}

function focusWheelKey(wheel: HTMLDivElement | null, key?: string) {
  const selector = key ? `[data-wheel-key="${CSS.escape(key)}"]` : 'button[aria-pressed="true"]';
  (wheel?.querySelector<HTMLButtonElement>(selector) ??
    wheel?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
}

export default function ScoreNoteWheel({
  ref, target, scrollRef, rest, duration, previewing, pitchedStaff, articulation, ornament, accidental, fermata, arpeggio,
  canArpeggiate, canTie, canSlur, tied, slurred, onDuration, onDots, onArticulation, onOrnament, onAccidental,
  onFermata, onArpeggio, onTie, onSlur, onToggleRest, onDismiss, graceEdit,
}: Props) {
  const wheelRef = useRef<HTMLDivElement>(null);
  const [category, setCategory] = useState<string>();
  const focusCategory = useRef<string | null | undefined>(undefined);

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
        focusWheelKey(wheel);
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

  const openCategory = (key: string) => {
    if (key === category) focusWheelKey(wheelRef.current);
    else {
      focusCategory.current = null;
      setCategory(key);
    }
  };

  const kind = rest ? '休止符' : '音符';
  const quarter = scoreDurations[2];
  const durations = scoreDurations.map<WheelOption>(({ name, value, note, rest: restGlyph }, index) => ({
    key: `duration-${index + 1}`,
    label: `改为${name}${kind}`,
    caption: name,
    icon: <DurationGlyph symbol={rest ? restGlyph : note} staffLine={rest && index < 2} />,
    keys: `${rest ? 'Shift+' : ''}${index + 1}`,
    shortcut: `${rest ? '⇧' : ''}${index + 1}`,
    pressed: duration === value,
    onClick: () => onDuration(value),
  }));
  const dots = writtenDotCount(duration);
  const fermataOption = {
    key: 'fermata', label: '延长号', caption: '延长号', icon: glyph('\ue4c0'), pressed: fermata, onClick: onFermata,
  };
  const conversion = {
    key: 'convert', label: rest ? '恢复为音符' : '转为休止符', caption: rest ? '恢复音符' : '转为休止',
    icon: <ArrowsLeftRight size={19} />,
    onClick: () => {
      focusCategory.current = null;
      setCategory(undefined);
      onToggleRest();
    },
  };
  const layer = (key: string, number: number, label: string, icon: ReactNode, choices: WheelOption[]): WheelCategory => ({
    key, number, label, icon, caption: label, shortcut: `⌥${number}`, keys: `Alt+${number}`,
    choices: key === 'duration' ? choices : choices.map((choice, index) => ({
      ...choice, shortcut: String(index + 1), keys: String(index + 1),
    })),
    onClick: () => openCategory(key),
  });
  const categories = [
    layer('duration', 1, '时值', <DurationGlyph symbol={rest ? quarter.rest : quarter.note} />, durations),
    layer('dots', 2, '附点', glyph('••'), markOptions(dotChoices, dots, onDots)),
  ];
  if (rest) {
    categories.push(layer('rest-marks', 3, '休止修饰', glyph('\ue4c0'), [fermataOption, conversion]));
  } else {
    if (pitchedStaff) categories.push(layer('accidental', 3, '变音', glyphPair('\ue262', '\ue260'), markOptions(accidentalChoices, accidental ?? 'key', onAccidental)));
    categories.push(layer('articulation', 4, '演奏法', glyphPair('\ue4a2', '\ue4a0'), [...markOptions(articulationChoices, articulation, onArticulation), fermataOption]));
    if (pitchedStaff) {
      const choices=markOptions(ornamentChoices, ornament, onOrnament);
      if (graceEdit) choices.push({key:'grace-spelling',label:graceEdit.label,caption:graceEdit.label,icon:glyph('\ue560'),onClick:graceEdit.onClick});
      categories.push(layer('ornament', 5, '装饰音', glyphPair('\ue566', '\ue56c'), choices));
    }
    if (canArpeggiate) categories.push(layer('arpeggio', 6, '琶音', glyph('\ue63c'), [
      { key: 'up', label: '向上琶音', caption: '向上', icon: glyph('\ue634'), pressed: arpeggio === 'up', onClick: () => onArpeggio('up') },
      { key: 'down', label: '向下琶音', caption: '向下', icon: glyph('\ue635'), pressed: arpeggio === 'down', onClick: () => onArpeggio('down') },
      { key: 'none', label: '取消琶音', caption: '取消', icon: glyph('–'), pressed: !arpeggio, onClick: () => onArpeggio() },
    ]));
    const connections: WheelOption[] = [];
    if (canTie) connections.push({ key: 'tie', label: '延音线', caption: '延音线', icon: glyph('⌣'), pressed: tied, onClick: onTie });
    if (canSlur) connections.push({ key: 'slur', label: '圆滑线', caption: '圆滑线', icon: glyph('⌢'), pressed: slurred, onClick: onSlur });
    categories.push(layer('connections', 7, '连线·转换', glyph('⌢'), [...connections, conversion]));
  }
  const current = categories.find(({ key }) => key === category);
  const options = current?.choices ?? categories;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!unmodified(event)) return;
    const direction = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const digit = current && current.key !== 'duration' && /^Digit([1-9])$/.exec(event.code)?.[1];
    if (digit) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) current?.choices[Number(digit) - 1]?.onClick();
    } else if (direction) {
      const controls = [...event.currentTarget.querySelectorAll('button')];
      const index = controls.indexOf(event.target as HTMLButtonElement);
      event.preventDefault();
      event.stopPropagation();
      controls[(index + direction + controls.length) % controls.length]?.focus();
    }
  };

  const back = () => {
    if (!current) return false;
    focusCategory.current = current.key;
    setCategory(undefined);
    return true;
  };
  useImperativeHandle(ref, () => ({
    back,
    openCategory(shortcut) {
      if (previewing || !wheelRef.current?.dataset.positioned) return false;
      const next = categories.find(({ number }) => number === shortcut);
      if (next) openCategory(next.key);
      return true;
    },
  }));

  useLayoutEffect(() => {
    const key = focusCategory.current;
    if (key === undefined) return;
    focusCategory.current = undefined;
    focusWheelKey(wheelRef.current, key ?? undefined);
  }, [category]);

  useLayoutEffect(() => {
    if (category && !current) setCategory(undefined);
  }, [category, current?.key]);

  const goBackOrClose = () => {
    if (back()) return;
    onDismiss();
    scrollRef.current?.focus({ preventScroll: true });
  };
  return (
    <div className="score-note-wheel" ref={wheelRef} role="group" aria-label={`${kind}快捷轮盘`}
      data-layer={current?.key ?? 'categories'} inert={previewing} onKeyDown={onKeyDown}>
      <span className="sr-only" aria-live="polite">{current?.label ?? '轮盘分类'}</span>
      {options.map((option, index) => <WheelSector key={option.key} option={option} index={index} count={Math.max(2, options.length)} />)}
      <button type="button" className="note-wheel-center" aria-label={current ? '返回轮盘分类' : '关闭轮盘'}
        aria-keyshortcuts="Escape" title={current ? '返回上一级（Esc）' : '关闭轮盘（Esc）'} onClick={goBackOrClose}>
        {current ? <ArrowBendUpLeft size={18} aria-hidden="true" /> : <X size={17} aria-hidden="true" />}
        <span className="note-wheel-caption" aria-hidden="true">{current ? '返回' : '关闭'}</span>
      </button>
    </div>
  );
}
