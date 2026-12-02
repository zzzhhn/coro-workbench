import {
  ArrowClockwise,
  ArrowCounterClockwise,
  CaretDown,
  Cursor,
  Hand,
  NotePencil,
} from '@phosphor-icons/react';
import type { Ref } from 'react';
import './score-entry-palette.css';

export type PaperTool = 'select' | 'barline' | 'pan' | 'zoom' | 'triplet' | 'slur' | 'tie';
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
  onVoice: (voice: Voice) => void;
}

const durations = [
  { value: 4, name: '全', note: '\ue1d2', rest: '\ue4e3' },
  { value: 2, name: '二分', note: '\ue1d3', rest: '\ue4e4' },
  { value: 1, name: '四分', note: '\ue1d5', rest: '\ue4e5' },
  { value: 0.5, name: '八分', note: '\ue1d7', rest: '\ue4e6' },
  { value: 0.25, name: '十六分', note: '\ue1d9', rest: '\ue4e7' },
  { value: 0.125, name: '三十二分', note: '\ue1db', rest: '\ue4e8' },
  { value: 0.0625, name: '六十四分', note: '\ue1dd', rest: '\ue4e9' },
];

const spanNames = { triplet: '三连音', slur: '圆滑线', tie: '延音线' };

function SelectGlyph() {
  return <svg className="entry-gesture-glyph" viewBox="0 0 40 40" aria-hidden="true">
    <path d="M8 4v29l7.6-6 7.8 11.1 5.2-3.6-7.4-11 11.2-2.8z"
      fill="currentColor" stroke="var(--entry-cursor-edge)" strokeWidth=".9" strokeLinejoin="round" />
  </svg>;
}

function ZoomGlyph() {
  return <svg className="entry-gesture-glyph" viewBox="0 0 40 40" aria-hidden="true">
    <circle cx="16" cy="15" r="10" fill="none" stroke="currentColor" strokeWidth="2.6" />
    <path d="m23.5 22.5 10.7 11" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" />
    <path className="entry-zoom-plus" d="M11.5 15h9M16 10.5v9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
  </svg>;
}

function LongDurationGlyph({ glyph, rest, half = false }: { glyph: string; rest?: boolean; half?: boolean }) {
  const baseline = half ? 19.5 : 15.25;
  return <svg className="entry-long-glyph" viewBox="0 0 36 36" aria-hidden="true">
    {rest ? <>
      <g transform={`translate(0 ${baseline}) scale(1 ${half ? 0.53 : 0.73})`}>
        <text x="7" y="0" fontSize="78" className="entry-long-note">{glyph}</text>
      </g>
      <path d={`M2.6 ${baseline}h30.8`} stroke="currentColor" strokeWidth="1.9" />
    </> : <text x="2.4" y="18" fontSize="66" className="entry-long-note">{glyph}</text>}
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
  tool, mode, duration, rest, voice, symbolActive, onTool, onDuration, onVoice,
}: Props) {
  const placing = mode === 'placing';
  const step = mode === 'step';
  return (
    <aside className="note-palette editing-toolbar crescendo-entry" aria-label="音符工具箱">
      <div className="entry-grid" role="group" aria-label="谱面操作">
        <button type="button" className="entry-key" aria-label="选择"
          title="选择音符或框选小节（Esc 退出当前工具）"
          aria-pressed={tool === 'select' && !placing && !step && !symbolActive} onClick={() => onTool('select')}>
          <SelectGlyph />
        </button>
        <button type="button" className="entry-key" aria-label="小节线"
          title="小节线（B）：点击已显示的小节边界，在该处插入空小节"
          aria-keyshortcuts="B"
          aria-pressed={tool === 'barline'} onClick={() => onTool('barline')}>
          <span className="entry-barline" aria-hidden="true" />
        </button>
        <button type="button" className="entry-key" aria-label="抓手平移" title="拖动谱面"
          aria-pressed={tool === 'pan'} onClick={() => onTool('pan')}>
          <Hand size={35} weight="duotone" aria-hidden="true" />
        </button>
        <button type="button" className="entry-key" aria-label="放大镜" title="点击谱面放大，按住 Shift 点击缩小"
          aria-pressed={tool === 'zoom'} onClick={() => onTool('zoom')}>
          <ZoomGlyph />
        </button>
      </div>
      <div className="entry-grid" role="group" aria-label="音符输入工具">
        {durations.map((value, index) => (
          <div className="entry-duration-pair" key={value.value}>
            <button type="button" className="entry-key duration-button" aria-label={`输入${value.name}音符`}
              aria-pressed={(placing || step) && !rest && duration === value.value}
              title={`${value.name}音符（${index + 1}）`}
              onClick={() => onDuration(value.value, false)}>
              {index === 0 ? <LongDurationGlyph glyph={value.note} /> :
                <span className={`entry-glyph entry-glyph--note-${index + 1}`} aria-hidden="true">{value.note}</span>}
            </button>
            <button type="button" className="entry-key rest-button" aria-label={`输入${value.name}休止符`}
              aria-pressed={placing && rest && duration === value.value}
              title={`${value.name}休止符（⇧${index + 1}）`}
              onClick={() => onDuration(value.value, true)}>
              {index < 2 ? <LongDurationGlyph glyph={value.rest} rest half={index === 1} /> :
                <span className={`entry-glyph entry-glyph--rest-${index + 1}`} aria-hidden="true">{value.rest}</span>}
            </button>
          </div>
        ))}
      </div>
      <div className="entry-grid" role="group" aria-label="连音">
        {(['triplet', 'slur', 'tie'] as const).map(kind => (
          <button type="button" key={kind} className={`entry-key entry-key--${kind}`} aria-label={spanNames[kind]}
            title={kind === 'tie' ? '在所选音符旁边添加延音线'
              : `${spanNames[kind]}${kind === 'slur' ? '（S）' : ''}：点选同一谱表、同一声部的首音和末音`}
            aria-keyshortcuts={kind === 'slur' ? 'S' : undefined}
            aria-pressed={tool === kind} onClick={() => onTool(kind)}>
            <SpanGlyph kind={kind} />
          </button>
        ))}
      </div>
      <div className="entry-voices" role="group" aria-label="记谱声部">
        {([1, 2, 3, 4] as const).map((number) => (
          <button type="button" key={number} className="entry-key"
            aria-pressed={voice === number} aria-label={`声部 ${number}`} aria-keyshortcuts={`Alt+${number}`}
            title={`声部 ${number}（⌥${number}），用于选中的音符或后续输入`}
            onClick={() => onVoice(number)}>
            {number}
          </button>
        ))}
      </div>
    </aside>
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
