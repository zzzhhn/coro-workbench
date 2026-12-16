import { ArrowRight, MicrophoneStage, PianoKeys } from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'motion/react';

type DocumentKind = 'source' | 'arrangement';

export function DocumentTabs({ active, hasArrangement, onSwitch }: {
  active: DocumentKind;
  hasArrangement: boolean;
  onSwitch: (next: DocumentKind) => void;
}) {
  const reduced = useReducedMotion();
  const tab = (kind: DocumentKind) => (
    <button role="tab" aria-selected={active === kind} tabIndex={active === kind ? 0 : -1}
      onClick={() => onSwitch(kind)}>
      {kind === 'source' ? <PianoKeys size={16} /> : <MicrophoneStage size={16} />}
      {kind === 'source' ? '原曲总谱' : '阿卡贝拉谱'}
      {active === kind && <motion.span aria-hidden="true" className="document-indicator"
        layoutId={reduced ? undefined : 'desk-document'}
        transition={{ duration: .2, ease: [.22, 1, .36, 1] }} />}
    </button>
  );

  return (
    <div className="document-tabs" role="tablist" aria-label="乐谱版本"
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        // Arrow keys belong to the tabs here, never to the score's note selection.
        event.preventDefault();
        event.stopPropagation();
        if (!hasArrangement) return;
        const first = event.key === 'Home' || (event.key !== 'End' && active === 'arrangement');
        event.currentTarget.querySelectorAll('button')[first ? 0 : 1].focus();
        onSwitch(first ? 'source' : 'arrangement');
      }}>
      {tab('source')}
      {hasArrangement && <><ArrowRight className="document-flow" size={13} />{tab('arrangement')}</>}
    </div>
  );
}
