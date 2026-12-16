import {
  ArrowClockwise,
  ArrowCounterClockwise,
  CaretDown,
  Cursor,
  Hand,
  LineVertical,
  MagnifyingGlass,
  NotePencil,
} from '@phosphor-icons/react';
import type { KeyboardEvent, ReactElement, Ref } from 'react';
import './score-entry-palette.css';
import WarmTooltip, { WarmTooltipGroup } from './rehearsal/WarmTooltip';

export type PaperTool = 'select' | 'barline' | 'pan' | 'zoom' | 'triplet' | 'beat-triplet' | 'slur' | 'tie';
export type EntryMode = 'closed' | 'ready' | 'placing' | 'step';
type Voice = 1 | 2 | 3 | 4;

interface Props {
  tool: PaperTool;
  mode: EntryMode;
  duration: number;
  rest: boolean;
  voice: Voice;
  symbolActive: boolean;
  onTool: (tool: PaperTool) => void;
  onDuration: (duration: number, rest: boolean) => void;
  onPreviewDuration: (duration: number, rest: boolean) => void;
  onClearPreview: () => void;
  previewing: boolean;
  replacing: boolean;
  onVoice: (voice: Voice) => void;
}

type DurationSymbol = readonly [glyph: string, size: number, x: number, baseline: number];

// Bravura anchors these glyphs to the staff. Offset them to center the ink in each key.
export const scoreDurations = [
  { value: 4, label: '1', name: '全', note: ['\ue1d2', 28, 5.6, 12], rest: ['\ue4e3', 28, 8, 10.2] },
  { value: 2, label: '1/2', name: '二分', note: ['\ue1d3', 18, 8.9, 18.6], rest: ['\ue4e4', 28, 8, 13.9] },
  { value: 1, label: '1/4', name: '四分', note: ['\ue1d5', 18, 9, 18.6], rest: ['\ue4e5', 24, 8.7, 12] },
  { value: 0.5, label: '1/8', name: '八分', note: ['\ue1d7', 18, 6.9, 18.6], rest: ['\ue4e6', 30, 8.3, 10.8] },
  { value: 0.25, label: '1/16', name: '十六分', note: ['\ue1d9', 18, 6.8, 18.6], rest: ['\ue4e7', 26, 7.8, 7.8] },
  { value: 0.125, label: '1/32', name: '三十二分', note: ['\ue1db', 17, 7.2, 19.5], rest: ['\ue4e8', 21, 8.2, 11.2] },
  { value: 0.0625, label: '1/64', name: '六十四分', note: ['\ue1dd', 15, 7.8, 20.1], rest: ['\ue4e9', 17, 8.4, 9.3] },
] as const;

const paperTools = [
  { id: 'select', label: '选择', hint: '选择音符或框选小节（Esc 退出当前工具）', Icon: Cursor },
  { id: 'barline', label: '小节线', hint: '小节线（B）：点击已显示的小节边界，在该处插入空小节', Icon: LineVertical },
  { id: 'pan', label: '抓手平移', hint: '拖动谱面', Icon: Hand },
  { id: 'zoom', label: '放大镜', hint: '点击谱面放大，按住 Shift 点击缩小', Icon: MagnifyingGlass },
] as const;

const spanNames = { triplet: '三连音', 'beat-triplet': '一拍内三等分', slur: '圆滑线', tie: '延音线' };

function ToolHint({ children, content, shortcut }: {
  children: ReactElement<Record<string, unknown>>; content: string; shortcut?: string;
}) {
  return <WarmTooltip content={content} shortcut={shortcut} side="right" size="sm" radius={5} gap={6}
    surfaceColor="var(--mast)" inkColor="var(--mast-text)" popBlur={0}>{children}</WarmTooltip>;
}

export function DurationGlyph({ symbol: [glyph, size, x, baseline], staffLine = false }: {
  symbol: DurationSymbol;
  staffLine?: boolean;
}) {
  return <svg className="entry-duration-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <text x={x} y={baseline} fontSize={size}>{glyph}</text>
    {staffLine && <path d={`M4 ${baseline}h16`} stroke="currentColor" />}
  </svg>;
}

function SpanNotehead({ x, y }: { x: number; y: number }) {
  return <ellipse cx={x} cy={y} rx="3.6" ry="2.4" transform={`rotate(-23 ${x} ${y})`} fill="currentColor" />;
}

function SpanGlyph({ kind }: { kind: keyof typeof spanNames }) {
  return <svg className="entry-span-glyph" viewBox="0 0 40 40" aria-hidden="true">
    {kind === 'triplet' ? <>
      <path d="M4 15v-5h11m10 0h11v5M10 32V17m12 15V17m12 15V17" stroke="currentColor" fill="none" strokeWidth="1.25" />
      <text x="20" y="13" textAnchor="middle" className="entry-triplet-number">3</text>
      <SpanNotehead x={7} y={32} /><SpanNotehead x={19} y={32} /><SpanNotehead x={31} y={32} />
    </> : kind === 'slur' ? <>
      <path d="M5 14q14-14 30 .5M11 31V17l22 5v10" stroke="currentColor" fill="none" strokeWidth="1.5" strokeLinecap="round" />
      <path d="m11 17 22 5v3l-22-5z" fill="currentColor" />
      <SpanNotehead x={8} y={31} /><SpanNotehead x={30} y={32} />
    </> : <>
      <path d="M12 26V7m18 19V7m-20 23q9 11 20 0" stroke="currentColor" fill="none" strokeWidth="1.4" strokeLinecap="round" />
      <SpanNotehead x={9} y={26} /><SpanNotehead x={27} y={26} />
    </>}
  </svg>;
}

export default function ScoreEntryPalette({
  tool, mode, duration, rest, voice, symbolActive, onTool, onDuration, onPreviewDuration, onClearPreview,
  previewing, replacing, onVoice,
}: Props) {
  const placing = mode === 'placing';
  const step = mode === 'step';
  const selecting = !placing && !step && !symbolActive;
  const durationKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const activatesButton = event.key === ' ' || event.key === 'Enter';
    if (event.key === 'Escape') {
      if (!previewing) return;
      event.stopPropagation();
      event.preventDefault();
      onClearPreview();
    } else if (activatesButton && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.stopPropagation();
      if (event.repeat) event.preventDefault();
    } else if (event.currentTarget.matches(':focus-visible') && !event.metaKey && !event.ctrlKey && !event.altKey &&
      !/^Digit[1-7]$/.test(event.code)) {
      event.stopPropagation();
    }
  };
  return (
    <WarmTooltipGroup delay={380} warmWindow={650}>
    <aside className="note-palette editing-toolbar score-entry-palette" aria-label="音符工具箱">
      <h2 className="desk-palette-heading"><NotePencil size={16} aria-hidden="true" />写谱</h2>
      <div className="entry-actions" role="group" aria-label="谱面操作">
          {paperTools.map(({ id, label, hint, Icon }) => (
            <ToolHint key={id} content={id === 'barline' ? '在小节边界插入空小节' : hint}
              shortcut={id === 'barline' ? 'B' : undefined}>
              <button type="button" className="entry-key" aria-label={label}
                aria-keyshortcuts={id === 'barline' ? 'B' : undefined}
                aria-pressed={tool === id && (id !== 'select' || selecting)} onClick={() => onTool(id)}>
                <Icon size={17} aria-hidden="true" />
              </button>
            </ToolHint>
          ))}
      </div>
      <div className="entry-grid entry-section" role="group" aria-label="音符输入工具">
        <div className="entry-duration-row entry-label" aria-hidden="true">
          <span>音符<kbd>1–7</kbd></span><span>时值</span><span>休止<kbd>⇧1–7</kbd></span>
        </div>
        {scoreDurations.map(({ value, label, name, note, rest: restSymbol }, index) => (
          <div className="entry-duration-row" key={value}>
            <button type="button" className="entry-key duration-button" aria-label={`输入${name}音符`}
              aria-description={replacing ? `将所选改为${name}音符` : undefined}
              aria-pressed={(placing || step) && !rest && duration === value}
              aria-keyshortcuts={String(index + 1)}
              title={`${replacing ? '将所选改为' : ''}${name}音符（${index + 1}）`}
              onPointerEnter={event => { if (event.pointerType !== 'touch') onPreviewDuration(value, false); }}
              onPointerLeave={onClearPreview}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) onPreviewDuration(value, false); }}
              onBlur={onClearPreview}
              onKeyDown={durationKeyDown}
              onClick={() => onDuration(value, false)}>
              <DurationGlyph symbol={note} />
            </button>
            <span className="entry-duration-value" aria-hidden="true">{label}</span>
            <button type="button" className="entry-key rest-button" aria-label={`输入${name}休止符`}
              aria-description={replacing ? `将所选改为${name}休止符` : undefined}
              aria-pressed={placing && rest && duration === value}
              aria-keyshortcuts={`Shift+${index + 1}`}
              title={`${replacing ? '将所选改为' : ''}${name}休止符（⇧${index + 1}）`}
              onPointerEnter={event => { if (event.pointerType !== 'touch') onPreviewDuration(value, true); }}
              onPointerLeave={onClearPreview}
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) onPreviewDuration(value, true); }}
              onBlur={onClearPreview}
              onKeyDown={durationKeyDown}
              onClick={() => onDuration(value, true)}>
              <DurationGlyph symbol={restSymbol} staffLine={index < 2} />
            </button>
          </div>
        ))}
      </div>
      <div className="entry-section" role="group" aria-label="连音">
        <h3 className="entry-label">连音</h3>
        <div className="entry-spans">
          {(['triplet', 'slur', 'tie'] as const).map(kind => (
            <ToolHint key={kind} shortcut={kind === 'slur' ? 'S' : undefined}
              content={kind === 'tie' ? '在所选音符旁边添加延音线' : `${spanNames[kind]}，点选同一谱表、同一声部的首音和末音`}>
              <button type="button" className="entry-key" aria-label={spanNames[kind]}
                aria-keyshortcuts={kind === 'slur' ? 'S' : undefined}
                aria-pressed={tool === kind} onClick={() => onTool(kind)}>
                <SpanGlyph kind={kind} />
              </button>
            </ToolHint>
          ))}
          <button type="button" className="entry-key fixed-beat-tool" aria-label="一拍内三等分"
            title="保持这一个四分拍的首尾：点选首音和第三音，先试听" aria-pressed={tool === 'beat-triplet'}
            onClick={() => onTool('beat-triplet')}>一拍内三等分</button>
        </div>
      </div>
      <div className="entry-section" role="group" aria-label="记谱声部">
        <h3 className="entry-label">声部</h3>
        <div className="entry-voices">
          {([1, 2, 3, 4] as const).map((number) => (
            <ToolHint key={number} shortcut={`⌥${number}`} content={`将选中音符或后续输入分到本谱表的声部 ${number}`}>
              <button type="button" className="entry-key" aria-pressed={voice === number}
                aria-label={`声部 ${number}`} aria-keyshortcuts={`Alt+${number}`} onClick={() => onVoice(number)}>
                {number}
              </button>
            </ToolHint>
          ))}
        </div>
      </div>
    </aside>
    </WarmTooltipGroup>
  );
}

interface EntryModeProps {
  tool: PaperTool;
  mode: EntryMode;
  rest: boolean;
  hasAnchor: boolean;
  canUndo: boolean;
  canRedo: boolean;
  entryToggle: Ref<HTMLButtonElement>;
  entryControls: Ref<HTMLDivElement>;
  onMode: (mode: EntryMode) => void;
  onInsert: (rest: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
}

export function EntryModeControls({
  tool, mode, rest, hasAnchor, canUndo, canRedo, entryToggle, entryControls, onMode, onInsert, onUndo, onRedo,
}: EntryModeProps) {
  const placing = mode === 'placing';
  const step = mode === 'step';
  const status = placing ? { label: '鼠标放音', text: rest ? '点谱放休止符' : '点谱放音' }
    : step ? { label: '逐步输入', text: 'A–G 写入' }
      : tool === 'barline' ? { label: '小节线', text: '在小节线处插入空小节' }
        : tool === 'pan' ? { label: '抓手平移', text: '拖动谱面' }
          : tool === 'zoom' ? { label: '放大镜', text: '点击放大，⇧ 点击缩小' }
            : tool !== 'select' ? { label: spanNames[tool], text: hasAnchor ? '点选末音' : '点选首音' }
              : undefined;

  return (
    <div className="entry-modes">
      <button type="button" className="icon-button" aria-label="撤销" title="撤销（⌘ Z）" disabled={!canUndo} onClick={onUndo}>
        <ArrowCounterClockwise size={16} aria-hidden="true" />
      </button>
      <button type="button" className="icon-button" aria-label="重做" title="重做（⌘ ⇧ Z）" disabled={!canRedo} onClick={onRedo}>
        <ArrowClockwise size={16} aria-hidden="true" />
      </button>
      <button type="button" ref={entryToggle} className="icon-button entry-mode-toggle"
        title="音符输入（P 鼠标放音，N 逐步输入）" aria-label="音符输入"
        aria-expanded={mode === 'ready'} aria-controls="score-note-entry-controls"
        onClick={() => onMode(mode === 'ready' ? 'closed' : 'ready')}>
        <NotePencil size={16} aria-hidden="true" />
        <CaretDown size={9} aria-hidden="true" />
      </button>
      <div id="score-note-entry-controls" ref={entryControls} hidden={mode !== 'ready'} className="entry-mode-menu">
        <button type="button" aria-label="鼠标放音" aria-keyshortcuts="P" onClick={() => onMode('placing')}>
          <Cursor size={16} aria-hidden="true" /> 鼠标放音
        </button>
        <button type="button" aria-label="逐步输入音符" aria-keyshortcuts="N" onClick={() => onMode('step')}>
          <NotePencil size={17} aria-hidden="true" /> 逐步输入
        </button>
        <button type="button" onClick={() => onInsert(false)}>在光标插入音符</button>
        <button type="button" onClick={() => onInsert(true)}>在光标插入休止符</button>
      </div>
      {status && (
        <div className="entry-status" role="status" aria-label={status.label}>
          <span>{status.text}</span>
          <button type="button" onClick={() => onMode('closed')}>退出</button>
        </div>
      )}
    </div>
  );
}
