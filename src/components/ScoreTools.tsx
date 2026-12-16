import { SettingSwitch } from './rehearsal/SquishSwitch';
import { useId, useRef, type KeyboardEvent } from 'react';
import { Check, CheckCircle, Code, DotsThree, FileText, Info, MusicNotes, SlidersHorizontal, Sparkle } from '@phosphor-icons/react';
import './score-tools.css';

export default function ScoreTools({
  showConfidence,
  onConfidenceChange,
  chordNavigation,
  onReview,
  onRecognitionDetails,
  source,
  onRepair,
  notationSuggestion,
  onEditXml,
}: {
  showConfidence: boolean;
  onConfidenceChange: (visible: boolean) => void;
  chordNavigation?: { open: boolean; toggle: () => void };
  onReview: () => void;
  onRecognitionDetails?: () => void;
  source?: { open: boolean; toggle: () => void; details: () => void };
  onRepair: () => void;
  notationSuggestion?: { targetTempo: number; open: () => void };
  onEditXml: () => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    popover.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const run = (action: () => void) => {
    close();
    action();
  };
  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!popover.current?.matches(':popover-open')) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  return (
    <div
      className="score-tools"
      onKeyDown={handleKeys}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
          popover.current?.hidePopover();
        }
      }}
    >
      <button
        type="button"
        className="icon-button score-tools-trigger"
        ref={trigger}
        popoverTarget={id}
        aria-label="更多乐谱工具"
        title="更多乐谱工具"
        onClick={(event) => {
          const button = event.currentTarget.getBoundingClientRect();
          const panel = popover.current;
          panel?.style.setProperty('--tools-top', `${button.bottom + 4}px`);
          panel?.style.setProperty('--tools-right', `${Math.max(8, document.documentElement.clientWidth - button.right)}px`);
        }}
      >
        <DotsThree size={21} weight="bold" />
      </button>
      <div
        id={id}
        ref={popover}
        popover="auto"
        className="score-tools-popover"
        role="group"
        aria-label="更多乐谱工具"
        onToggle={(event) => {
          if (event.newState === 'open') reviewButton.current?.focus({ preventScroll: true });
        }}
      >
        <button ref={reviewButton} type="button" onClick={() => run(onReview)}>
          <CheckCircle size={16} /> 排练前校对
        </button>
        {chordNavigation && (
          <button type="button" onClick={() => run(chordNavigation.toggle)} aria-pressed={chordNavigation.open}>
            <MusicNotes size={16} /> 和弦导航
            {chordNavigation.open && <Check size={14} className="score-tools-active" aria-hidden="true" />}
          </button>
        )}
        <label className="score-tools-check" title="在谱面上高亮低置信或存在模型分歧的音符">
          <SettingSwitch
            checked={showConfidence}
            onChange={checked => onConfidenceChange(checked)}
          />
          <span>高亮可疑音符</span>
        </label>
        {onRecognitionDetails && (
          <button type="button" onClick={() => run(onRecognitionDetails)}>
            <Info size={16} /> 识别资料
          </button>
        )}
        {source && (
          <>
            <button type="button" onClick={() => run(source.toggle)} aria-keyshortcuts="O" aria-pressed={source.open}>
              <FileText size={16} /> 原谱对照 <kbd aria-hidden="true">O</kbd>
              {source.open && <Check size={14} aria-hidden="true" />}
            </button>
            <button type="button" onClick={() => run(source.details)}>
              <Info size={16} /> 原谱资料
            </button>
          </>
        )}
        <button type="button" onClick={() => run(onRepair)} title="移调、节奏量化、高低音谱表与批量歌词">
          <SlidersHorizontal size={16} /> 整理与批量校正
        </button>
        {notationSuggestion && (
          <button
            type="button"
            title={`将记谱单位调整为 ${notationSuggestion.targetTempo.toFixed(1)} BPM，减少细碎符号`}
            onClick={() => run(notationSuggestion.open)}
          >
            <Sparkle size={16} /> 记谱建议
          </button>
        )}
        <button type="button" onClick={() => run(onEditXml)}>
          <Code size={16} /> 编辑 MusicXML 源码
        </button>
      </div>
    </div>
  );
}
