import { useEffect, useMemo, useRef, useState } from 'react';
import { SpeakerHigh } from '@phosphor-icons/react';
import { useReducedMotion } from 'motion/react';
import { pitchName } from '../../../lib/music';
import OptionWheel from './OptionWheel';

export function RangeAudition({ voice, low, high, end, referenceOnly, onApply, onClose, onListen }: {
  voice: string; low: number; high: number; end: 0 | 1; referenceOnly: boolean; onApply?: (pitch: number) => void;
  onClose: () => void; onListen: (pitch: number) => Promise<void>;
}) {
  const initial = end ? high : low;
  const first = end ? low + 1 : 0;
  const last = end ? 127 : high - 1;
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState('');
  const choices = useMemo(() => Array.from({ length: last - first + 1 }, (_, i) => pitchName(first + i)), [first, last]);
  const container = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  useEffect(() => {
    const group = container.current;
    group?.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true });
    // The sticky generation buttons must not cover the candidate or its Apply action.
    const actions = group?.closest('dialog')?.querySelector('.arrange-actions');
    if (group && actions && group.getBoundingClientRect().bottom + 8 > actions.getBoundingClientRect().top)
      group.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }, []);
  const hear = async () => {
    setError('');
    try { await onListen(draft); } catch { setError('参考音未能播放，可重试或直接选择音高。'); }
  };
  return <div className="range-audition" ref={container} role="group" aria-label={`${voice}音域试唱`}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
    <div className="range-wheel-slot"><OptionWheel items={choices} ariaLabel={`${voice}${end ? '最高音' : '最低音'}候选`}
      defaultSelected={initial - first} onChange={i => setDraft(first + i)} fontSize={1.05} spacing={1.55}
      inset={18} curve={.45} tilt={reduce ? 0 : 5} smoothing={reduce ? 0 : 65} blur={0} fade={.14}
      minOpacity={.6} textColor="var(--muted)" activeColor="var(--accent)" /></div>
    <div className="range-audition-actions"><small>{voice}{end ? '最高音' : '最低音'} · {referenceOnly ? '原谱' : pitchName(initial)} → {pitchName(draft)}</small>
      <button type="button" className="secondary-button" onClick={() => void hear()}><SpeakerHigh size={15}/>听参考音</button>
      {onApply && <button type="button" className="secondary-button" onClick={() => onApply(draft)}>采用 {pitchName(draft)}</button>}
      <button type="button" className="text-button" onClick={onClose}>取消试唱</button>
    </div>{error && <p role="alert">{error}</p>}
  </div>;
}
