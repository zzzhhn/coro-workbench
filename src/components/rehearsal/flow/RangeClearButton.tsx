import { useEffect, useRef } from 'react';

/** The fuse expires only the shortcut. App owns the actual reversible score edit. */
export function RangeClearButton({ receipt, context, onClear, onUndo, onExpire }: {
  receipt?: number; context: string; onClear: () => void; onUndo: () => void; onExpire: (id: number) => void;
}) {
  const line = useRef<HTMLElement>(null);
  const timer = useRef<Animation | null>(null);
  const hovered = useRef(false);
  const expire = useRef(onExpire);
  expire.current = onExpire;
  const sync = () => {
    if (document.hidden || hovered.current) timer.current?.pause();
    else if (timer.current?.playState === 'paused') timer.current.play();
  };
  useEffect(() => {
    if (receipt === undefined || !line.current) return;
    hovered.current = false;
    const anim = line.current.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: 5000, fill: 'forwards' });
    timer.current = anim;
    anim.onfinish = () => expire.current(receipt);
    sync(); document.addEventListener('visibilitychange', sync);
    return () => { document.removeEventListener('visibilitychange', sync); anim.onfinish = null; anim.cancel(); timer.current = null; };
  }, [receipt]);
  const armed = receipt !== undefined;
  return <button type="button" className="range-clear-fuse" data-armed={armed}
    title={armed ? `撤销清空${context}；倒计时结束后仍可用工具栏撤销或 ⌘Z` : `清空${context}，保留小节`}
    onPointerEnter={e => { if (e.pointerType === 'mouse' && armed) { hovered.current = true; sync(); } }}
    onPointerLeave={() => { hovered.current = false; sync(); }}
    onKeyDown={e => { if (armed && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onUndo(); } }}
    onClick={armed ? onUndo : onClear}>{armed ? '撤销清空' : '清空'}{armed && <i ref={line} aria-hidden="true" />}</button>;
}
