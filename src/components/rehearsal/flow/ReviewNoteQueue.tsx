import { useId, useLayoutEffect, useRef, useState } from 'react';
import { SpeakerHigh } from '@phosphor-icons/react';
import { pitchName } from '../../../lib/music';
import type { Selection } from '../../../lib/editor';
import type { NoteEvent, ScorePart } from '../../../lib/types';

type Row = { note: NoteEvent; part: ScorePart };
const keyOf = ({ part, note }: Row) => JSON.stringify([part.id, note.id]);

/** The gliding list cursor is not an editor selection. Only activation locates a note. */
export function ReviewNoteQueue({ rows, bar, onLocate, onListen, onEdit }: {
  rows: Row[]; bar: number; onLocate: (note: Selection) => void;
  onListen: (part: ScorePart, midi: number) => void; onEdit: () => void;
}) {
  const items = rows.slice(0, 30);
  const [cursor, setCursor] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const active = Math.max(0, items.findIndex(row => keyOf(row) === cursor));
  const detail = items.find(row => keyOf(row) === opened);
  const activeKey = items[active] && keyOf(items[active]);
  const [ring, setRing] = useState({ y: 0, height: 0 });
  useLayoutEffect(() => {
    const el = list.current;
    const option = el?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!el || !option) return;
    const place = () => {
      const y = option.offsetTop, height = option.offsetHeight;
      setRing(prev => prev.y === y && prev.height === height ? prev : { y, height });
      if (y < el.scrollTop) el.scrollTop = y;
      else if (y + height > el.scrollTop + el.clientHeight) el.scrollTop = y + height - el.clientHeight;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el); observer.observe(option); observer.observe(option.parentElement!);
    return () => observer.disconnect();
  }, [active, activeKey, items.length]);
  if (!items.length) return null;
  const open = (row: Row) => {
    const key = keyOf(row); setCursor(key); setOpened(key);
    list.current?.focus({ preventScroll: true });
    onLocate({ partId: row.part.id, noteId: row.note.id });
  };
  return <section className="flow-review-queue" aria-label="待校对队列">
    <h4>逐音校对 <small>显示 {items.length} / {rows.length}</small></h4>
    <div className="queue-viewport" role="listbox" aria-label="待校对音符" tabIndex={0} ref={list}
      aria-activedescendant={`${id}-${active}`} onKeyDown={e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const next = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: items.length - 1 }[e.key];
        if (next !== undefined) {
          e.preventDefault(); e.stopPropagation(); setCursor(keyOf(items[Math.min(items.length - 1, Math.max(0, next))]));
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) open(items[active]);
        }
      }}>
      <div className="queue-rows">
        <i className="queue-ring" aria-hidden="true" style={{ transform: `translateY(${ring.y}px)`, height: ring.height }} />
        {items.map((row, i) => <div className="queue-row" role="option" aria-selected={i === active} id={`${id}-${i}`}
          data-index={i} key={keyOf(row)} onClick={() => open(row)}>
          <span>{row.part.shortName} · 第 {Math.floor(row.note.start / bar) + 1} 小节</span>
          <b>{row.note.midi === null ? '休止' : pitchName(row.note.midi)} <small title="模型置信分，未经校准，不等于准确率">{Math.round(row.note.confidence! * 100)} 分</small></b>
        </div>)}
      </div>
    </div>
    {detail && <div className="queue-detail" aria-label="校对音符详情">
      <p><b>{detail.note.midi === null ? '休止' : pitchName(detail.note.midi)}</b> · {detail.part.name} · 第 {Math.floor(detail.note.start / bar) + 1} 小节，第 {+(detail.note.start % bar + 1).toFixed(3)} 拍</p>
      <button type="button" disabled={detail.note.midi === null} onClick={() => { if (detail.note.midi !== null) onListen(detail.part, detail.note.midi); }}><SpeakerHigh size={14}/>试听音高</button>
      <button type="button" onClick={() => { open(detail); onEdit(); }}>编辑音符</button>
      <button type="button" onClick={() => { setOpened(undefined); list.current?.focus({ preventScroll: true }); }}>回到队列</button>
    </div>}
    <small>↑ ↓ 浏览，Enter 查看；浏览不会改谱。</small>
  </section>;
}
