import { useId, useLayoutEffect, useRef, useState } from 'react';
import { SpeakerHigh } from '@phosphor-icons/react';
import { beatsPerBar, pitchName } from '../../../lib/music';
import { reviewKindLabels, sameIssue, type ReviewIssue } from '../../../lib/noteInput';
import type { NoteEvent, ScorePart, ScoreProject } from '../../../lib/types';

const pageSize = 30;

/** Browsing moves only the list cursor. Activation uses the same route as [ and ]. */
export function ReviewNoteQueue({ rows, project, position, onLocate, onListen, onEdit }: {
  rows: ReviewIssue[]; project: ScoreProject; position: number; onLocate: (issue: ReviewIssue) => void;
  onListen: (part: ScorePart, midi: number, delivery?: NoteEvent['vocalDelivery']) => void; onEdit: () => void;
}) {
  const [cursor, setCursor] = useState<ReviewIssue>();
  const [opened, setOpened] = useState<ReviewIssue>();
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  // A toolbar jump takes priority over a previously browsed row.
  useLayoutEffect(() => {
    setCursor(undefined);
    setOpened(old => old && position && rows[position - 1] && sameIssue(rows[position - 1], old) ? old : undefined);
  }, [position, rows]);
  const index = cursor ? rows.findIndex(row => sameIssue(row, cursor)) : -1;
  const active = index >= 0 ? index : Math.max(0, position - 1);
  const offset = Math.floor(active / pageSize) * pageSize;
  const items = rows.slice(offset, offset + pageSize);
  const detail = opened && rows.find(row => sameIssue(row, opened));
  const part = detail && project.parts.find(p => p.id === detail.partId);
  const note = part?.notes.find(n => n.id === detail?.noteId);
  const bar = beatsPerBar(project);
  const pitch = note?.midi;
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
  }, [active, rows, items.length]);
  if (!items.length) return null;
  const open = (row: ReviewIssue) => {
    setCursor(row); setOpened(row);
    list.current?.focus({ preventScroll: true });
    onLocate(row);
  };
  const browse = (i: number) => {
    setCursor(rows[Math.min(rows.length - 1, Math.max(0, i))]);
    setOpened(undefined);
    list.current?.focus({ preventScroll: true });
  };
  return <section className="flow-review-queue" aria-label="待校对队列">
    <h4>谱面校对 <small>{offset + 1}～{offset + items.length} / {rows.length}</small>
      {rows.length > pageSize && <span>
        <button type="button" disabled={!offset} onClick={() => browse(offset - pageSize)}>上一页</button>
        <button type="button" disabled={offset + pageSize >= rows.length} onClick={() => browse(offset + pageSize)}>下一页</button>
      </span>}
    </h4>
    <div className="queue-viewport" role="listbox" aria-label="待校对位置" tabIndex={0} ref={list}
      aria-activedescendant={`${id}-${active}`} onKeyDown={e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const next = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: rows.length - 1 }[e.key];
        if (next !== undefined) {
          e.preventDefault(); e.stopPropagation(); browse(next);
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); e.stopPropagation(); if (!e.repeat) open(rows[active]);
        }
      }}>
      <div className="queue-rows">
        <i className="queue-ring" aria-hidden="true" style={{ transform: `translateY(${ring.y}px)`, height: ring.height }} />
        {items.map((row, i) => {
          const voice = project.parts.find(p => p.id === row.partId);
          const target = voice?.notes.find(n => n.id === row.noteId);
          const n = offset + i;
          return <div className="queue-row" role="option" aria-selected={n === active} id={`${id}-${n}`}
            aria-posinset={n + 1} aria-setsize={rows.length} data-index={n} key={n} onClick={() => open(row)}>
            <span>{voice && `${voice.shortName} · `}第 {row.measure} 小节</span>
            <b>{target && (target.midi === null ? '休止' : target.vocalDelivery ? '念白' : pitchName(target.midi))} <small>{reviewKindLabels[row.kind]}</small></b>
          </div>;
        })}
      </div>
    </div>
    {detail && <div className="queue-detail" aria-label="校对详情">
      <p>{part && `${part.name} · `}第 {detail.measure} 小节{note && `，第 ${+(note.start % bar + 1).toFixed(3)} 拍`}</p>
      <p>{detail.message}</p>
      {part && pitch != null && <button type="button" onClick={() => onListen(part, pitch, note?.vocalDelivery)}><SpeakerHigh size={14}/>{note?.vocalDelivery ? '试听念白' : '试听音高'}</button>}
      {note && <button type="button" onClick={() => { open(detail); onEdit(); }}>编辑音符</button>}
      <button type="button" onClick={() => { setOpened(undefined); list.current?.focus({ preventScroll: true }); }}>回到队列</button>
    </div>}
    <small>↑ ↓ 浏览，Enter 查看；浏览不会改谱。</small>
  </section>;
}
