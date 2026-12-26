import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowCounterClockwise,
  ArrowClockwise,
  CaretLeft,
  CaretRight,
  Check,
  Crosshair,
  DownloadSimple,
  Headphones,
  MapPin,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  Trash,
  X,
} from '@phosphor-icons/react';
import type { PlaybackState } from '../lib/audio';
import type { AuditionRequest } from '../lib/auditionLink';
import type { Selection } from '../lib/editor';
import type { ScoreProject, ScorePart } from '../lib/types';
import {
  listeningKeys,
  listeningTimeline,
  listeningExport,
  sections,
  type ListeningKey,
  type ListeningChange,
  type ListeningMark,
  type ListeningPoint,
} from '../lib/listeningMarks';
import { downloadFile } from '../lib/storage';
import ScoreView, { type ScoreFocus } from './ScoreView';
import { useListeningLog } from './useListeningLog';
import './listening-review.css';

type Clip = { from: number; to: number; loop: boolean };
interface Props {
  project: ScoreProject;
  source: ScoreProject;
  parts: ScorePart[];
  pack?: AuditionRequest;
  state: PlaybackState;
  busy: boolean;
  error?: string;
  position: (timestamp?: number) => number;
  onPlay: (beat: number, clip?: Clip) => void;
  onStop: (beat?: number) => void;
  onMix: (mix: ScorePart[]) => void;
  onExit: () => void;
}

const statusLabels = {
  opening: '读取标记中',
  ready: '本机自动保存',
  writing: '保存中',
  saved: '本机已保存',
  browser: '仅存浏览器',
  temporary: '未保存，请导出',
};
const timeText = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
const beatText = (beat: number) => (Math.floor(beat * 100) / 100).toFixed(2);
const markText = (point: Pick<ListeningPoint, 'bar' | 'beatInBar'>) =>
  '第 ' + point.bar + ' 小节 · ' + beatText(point.beatInBar) + ' 拍';

export default function ListeningReview({
  project,
  source,
  parts,
  pack,
  state,
  busy,
  error,
  position,
  onPlay,
  onStop,
  onMix,
  onExit,
}: Props) {
  const timeline = useMemo(
    () => listeningTimeline(project, source, pack?.review?.origin, pack?.review?.through),
    [project, source, pack],
  );
  const { marks, state: storage, score, add, revise, retry } = useListeningLog(project, pack?.sha256);
  const [follow, setFollow] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [panel, setPanel] = useState(() => window.matchMedia('(min-width: 1000px)').matches);
  const [mixId, setMixId] = useState('');
  const [focus, setFocus] = useState<ScoreFocus>({ measure: timeline.locate(state.beat).bar });
  const [picked, setPicked] = useState<{ selection: Selection; beat: number }>();
  const [current, setCurrent] = useState<string>();
  const [clip, setClip] = useState<{ id: string; loop: boolean }>();
  const [removed, setRemoved] = useState<{ entry: ListeningChange; point: ListeningPoint }>();
  const [flash, setFlash] = useState<Partial<Record<ListeningKey, number>>>({});
  const [barInput, setBarInput] = useState<string>();
  const [notice, setNotice] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const markButton = useRef<HTMLButtonElement>(null);
  const mix = useRef(parts);
  const here = timeline.locate(state.beat);
  const active = state.playing || busy;
  const selected = marks.find((m) => m.id === current) ?? marks[0];
  const available = useMemo(() => new Set(timeline.sections.values()), [timeline]);
  const names = useMemo(() => new Map(parts.map((p) => [p.id, p.shortName])), [parts]);
  const phrase = clip && active ? marks.find((m) => m.id === clip.id) : undefined;
  const pickedSection = picked && timeline.sections.get(picked.selection.partId);
  const narrow = () => window.matchMedia('(max-width: 999px)').matches;

  function listenTo(id: string) {
    const isSection = id.startsWith('section:');
    mix.current = !id
      ? parts
      : parts.map((part) => {
          const solo = isSection ? timeline.sections.get(part.id) === id.slice(8) : part.id === id.slice(5);
          return { ...part, muted: !solo, solo };
        });
    setMixId(id);
    onMix(mix.current);
  }
  function seek(time: number, resume = active, partId?: string) {
    const at = timeline.locate(time);
    setClip(undefined);
    setPicked(undefined);
    setFocus({ measure: at.bar, partId });
    if (resume) onPlay(at.beat);
    else onStop(at.beat);
  }
  function toggle() {
    setClip(undefined);
    setPicked(undefined);
    if (active) onStop(position());
    else onPlay(state.beat >= timeline.end - 0.01 ? 0 : state.beat);
  }
  function move(delta: number) {
    const bar = timeline.locate(position()).bar + delta;
    seek((Math.min(project.measures, Math.max(1, bar)) - 1) * timeline.length);
  }
  function go(mark: ListeningMark, replay?: 'once' | 'loop') {
    const { point, id } = mark;
    setNotice('');
    setCurrent(id);
    if (narrow() && replay) setPanel(false);
    if (!replay) seek(point.beat, false, point.partIds[0]);
    else if (phrase?.id === id && clip?.loop === (replay === 'loop'))
      seek(point.beat, false, point.partIds[0]);
    else {
      setPicked(undefined);
      setFocus({ measure: point.bar, partId: point.partIds[0] });
      const loop = replay === 'loop';
      setClip({ id, loop });
      onPlay(point.from, { from: point.from, to: point.to, loop });
    }
  }
  function flag(key: ListeningKey, timestamp: number, target?: typeof picked) {
    const beat = target ? target.beat : position(timestamp);
    const point = timeline.point(key, beat, state.playing, mix.current, target?.selection);
    if (!point) return;
    const entry = add(point);
    setCurrent(entry.id);
    setFlash((last) => ({ ...last, [key]: (last[key] ?? 0) + 1 }));
    setNotice(listeningKeys[key] + ' · ' + markText(point));
    if (list.current) list.current.scrollTop = 0;
  }
  function remove(mark: ListeningMark) {
    if (phrase?.id === mark.id) {
      onStop();
      setClip(undefined);
    }
    setRemoved({ entry: revise(mark, null), point: mark.point });
    if (mark.id === current) setCurrent(undefined);
  }
  function restore() {
    if (!removed) return;
    setCurrent(revise(removed.entry, removed.point).id);
    setRemoved(undefined);
  }
  function save() {
    const json = listeningExport(project, score, marks);
    downloadFile(
      JSON.stringify(json, null, 2),
      'Coro-听评-' + (score.slice(0, 10) || '未同步') + '.json',
      'application/json',
    );
  }

  // Use the event's time before any React update or SVG work. Independent
  // keydowns form a chord; only auto-repeat is discarded.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest('textarea, input:not([type=range]), select, [role=textbox]'))
    )
      return;
    if (event.key === 'Escape' && panel && narrow()) {
      setPanel(false);
      markButton.current?.focus();
      return;
    }
    const key = (
      event.code.startsWith('Key') ? event.code.slice(3) : event.key.toUpperCase()
    ) as ListeningKey;
    if (sections.includes(key) && available.has(key)) {
      if (!event.repeat) flag(key, event.timeStamp);
    } else if (event.code === 'Space') {
      if (!event.repeat) toggle();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (target instanceof HTMLInputElement) return;
      move(event.key === 'ArrowLeft' ? -1 : 1);
    } else return;
    event.preventDefault();
  });
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!active) setClip(undefined);
  }, [active]);
  // A pin may refer to an older entry far down a long list. Reveal its
  // actions without scrolling the music or moving keyboard focus.
  useEffect(() => {
    const journal = list.current;
    if (!panel || !journal || !current) return;
    const row = journal.querySelector<HTMLElement>('li[data-current=true]');
    if (!row) return;
    const area = journal.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (box.top < area.top || box.bottom > area.bottom) journal.scrollTop += box.top - area.top;
  }, [current, panel]);

  return (
    <main className="listening-review" aria-label="看谱听评" data-log={panel}>
      <header className="lr-top">
        <button onClick={onExit} className="lr-back" aria-label="返回工作台">
          <ArrowLeft size={18} />
          <span>工作台</span>
        </button>
        <div className="lr-heading">
          <span>听评</span>
          <h1 title={project.title}>{project.title}</h1>
        </div>
        <div className="lr-storage" data-state={storage}>
          {storage === 'saved' && <Check size={15} />}
          <span>{statusLabels[storage]}</span>
          {['browser', 'temporary'].includes(storage) && (
            <button aria-label="重试同步" title="重试同步" onClick={retry}>
              <ArrowClockwise size={16} />
            </button>
          )}
        </div>
        <button
          className="lr-export"
          onClick={save}
          disabled={!marks.length}
          aria-label="导出听评 JSON"
          title="导出听评 JSON"
        >
          <DownloadSimple size={17} />
          <span>导出</span>
        </button>
      </header>
      <div className="lr-tools">
        <label className="lr-mix">
          <Headphones size={17} />
          <select
            aria-label="选择试听声部"
            value={mixId}
            onChange={(e) => {
              listenTo(e.target.value);
              e.currentTarget.blur();
            }}
          >
            <option value="">
              {parts.some((v) => v.muted || v.solo || !v.volume) ? '当前混音' : '全部声部'}
            </option>
            <optgroup label="分组听">
              {sections
                .filter((k) => available.has(k))
                .map((k) => (
                  <option key={k} value={'section:' + k}>
                    {k} · {listeningKeys[k]}
                  </option>
                ))}
            </optgroup>
            <optgroup label="单人听">
              {parts.map((part) => (
                <option key={part.id} value={'part:' + part.id}>
                  {part.shortName}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <button
          aria-pressed={follow}
          className="lr-follow"
          onClick={() => setFollow(!follow)}
          title="跟随播放位置"
          aria-label="跟随播放"
        >
          <Crosshair size={16} />
          <span>跟随</span>
        </button>
        {picked && pickedSection && (
          <button className="lr-pick" onClick={(e) => flag(pickedSection, e.timeStamp, picked)}>
            <MapPin size={16} />
            只标 {names.get(picked.selection.partId)}
          </button>
        )}
        <div className="lr-zoom">
          <button aria-label="缩小乐谱" disabled={zoom <= 60} onClick={() => setZoom((z) => z - 10)}>
            <Minus size={14} />
          </button>
          <button aria-label="还原缩放" onClick={() => setZoom(100)}>
            {zoom}%
          </button>
          <button aria-label="放大乐谱" disabled={zoom >= 170} onClick={() => setZoom((z) => z + 10)}>
            <Plus size={14} />
          </button>
        </div>
        <button
          className="lr-toggle"
          ref={markButton}
          aria-controls="lr-journal"
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
          <MapPin weight={panel ? 'fill' : 'regular'} size={17} />
          标记 <b>{marks.length}</b>
        </button>
      </div>
      <div className="lr-center">
        <div
          className="score-scroll"
          tabIndex={-1}
          data-testid="score-scroll"
          onClick={(event) => {
            if (!(event.target instanceof Element)) return;
            const id = event.target.closest<SVGElement>('.listening-pin')?.dataset.mark;
            const mark = id && marks.find((m) => m.id === id);
            if (mark) {
              go(mark);
              setPanel(true);
            }
          }}
        >
          <ScoreView
            project={project}
            beat={state.beat}
            playing={state.playing}
            zoom={zoom}
            focus={focus}
            selection={picked?.selection}
            readingMode
            showConfidence={false}
            followPlayback={follow}
            listeningMarks={marks}
            onSelect={(selection, beat) => {
              if (beat === undefined) return;
              seek(beat, false, selection.partId);
              setPicked({ selection, beat });
            }}
          />
        </div>
        {error && (
          <div className="lr-error" role="alert">
            {error}
          </div>
        )}
        <div className="lr-notice" role="status">
          {notice}
        </div>
        {panel && (
          <button className="lr-dim" tabIndex={-1} aria-label="收起标记" onClick={() => setPanel(false)} />
        )}
        <aside id="lr-journal" hidden={!panel} aria-label="听评记录">
          <div className="lr-journal-head">
            <h2>
              听评记录 <small>{marks.length}</small>
            </h2>
            {removed && (
              <button onClick={restore}>
                <ArrowCounterClockwise size={14} />
                撤销删除
              </button>
            )}
            <button
              aria-label="关闭标记列表"
              onClick={() => {
                setPanel(false);
                markButton.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          </div>
          {!marks.length && (
            <div className="lr-blank">
              <MapPin size={28} />
              <h3>听到哪里，就标哪里</h3>
              <p>
                按下方的声部键，在当前拍落标。可以同时按，例如 <kbd>S</kbd> + <kbd>B</kbd>。
              </p>
              <p>想细到某一位，点谱上的音符，再点「只标」。</p>
            </div>
          )}
          <ol ref={list}>
            {marks.map((mark) => {
              const { point, id } = mark;
              const open = selected?.id === id;
              const replaying = phrase?.id === id;
              const label = point.partIds.map((v) => names.get(v)).join('、');
              return (
                <li key={id} data-section={point.section} data-id={id} data-current={open}>
                  <button
                    className="lr-location"
                    aria-label={'定位 ' + label + ' ' + markText(point)}
                    onClick={() => go(mark)}
                  >
                    <b>{point.section}</b>
                    <span>
                      <strong>{label}</strong>
                      <small>{markText(point)}</small>
                    </span>
                    <time>{timeText(point.scoreSeconds)}</time>
                  </button>
                  {open ? (
                    <div className="lr-item">
                      <div className="lr-clocks">
                        {point.referenceBar !== null && <span>对听第 {point.referenceBar} 小节</span>}
                        {point.sourceSeconds !== null && (
                          <span>原曲 {point.sourceSeconds.toFixed(2)} 秒</span>
                        )}
                      </div>
                      <textarea
                        rows={2}
                        maxLength={800}
                        aria-label={'备注 ' + label}
                        placeholder="记一句听感…"
                        value={point.memo}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Escape' ||
                            (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)
                          ) {
                            e.preventDefault();
                            e.currentTarget.blur();
                          }
                        }}
                        onChange={(e) => revise(mark, { ...point, memo: e.target.value })}
                      />
                      <div className="lr-actions">
                        <button
                          title="从前两拍听到后两拍"
                          aria-pressed={replaying && !clip?.loop}
                          onClick={() => go(mark, 'once')}
                        >
                          {replaying && !clip?.loop ? (
                            <Pause size={14} weight="fill" />
                          ) : (
                            <Play size={14} weight="fill" />
                          )}
                          复听
                        </button>
                        <button
                          title="循环前后各两拍"
                          aria-pressed={replaying && !!clip?.loop}
                          onClick={() => go(mark, 'loop')}
                        >
                          <Repeat size={15} />
                          循环
                        </button>
                        <button aria-label="删除标记" onClick={() => remove(mark)}>
                          <Trash size={16} />
                        </button>
                      </div>
                    </div>
                  ) : (
                    point.memo && <p className="lr-note">{point.memo}</p>
                  )}
                </li>
              );
            })}
          </ol>
        </aside>
      </div>
      <div className="lr-keys" role="group" aria-label="标记声部，可同时按下">
        <div>
          <strong>按键打标</strong>
          <span>可同时按</span>
        </div>
        {sections.filter(key => key !== 'M' || available.has(key)).map((key) => (
          <button
            key={key}
            data-section={key}
            disabled={!available.has(key)}
            aria-keyshortcuts={key}
            title={'标记' + listeningKeys[key]}
            aria-label={'标记' + listeningKeys[key] + ' ' + key}
            onPointerDown={(event) => {
              if (event.button === 0) flag(key, event.timeStamp);
            }}
            onClick={(event) => {
              // Keyboard/assistive activation has no preceding pointer press.
              if (event.detail === 0) flag(key, event.timeStamp);
            }}
          >
            <kbd>{key}</kbd>
            <span>{listeningKeys[key]}</span>
            {flash[key] && <i key={flash[key]} />}
          </button>
        ))}
      </div>
      <footer className="lr-player" aria-label="回放">
        <div className="lr-controls">
          <button aria-label="回到开头" onClick={() => seek(0)}>
            <SkipBack weight="fill" size={18} />
          </button>
          <button aria-label="上一小节" aria-keyshortcuts="ArrowLeft" onClick={() => move(-1)}>
            <CaretLeft size={19} />
          </button>
          <button
            className="lr-play"
            aria-label={active ? '暂停' : '播放'}
            aria-keyshortcuts="Space"
            title="空格 · 播放或暂停"
            onClick={toggle}
          >
            {active ? <Pause weight="fill" size={21} /> : <Play weight="fill" size={21} />}
          </button>
          <button aria-label="下一小节" aria-keyshortcuts="ArrowRight" onClick={() => move(1)}>
            <CaretRight size={19} />
          </button>
        </div>
        <form
          className="lr-bar"
          onSubmit={(event) => {
            event.preventDefault();
            if (barInput) seek((Number(barInput) - 1) * timeline.length);
            event.currentTarget.querySelector('input')?.blur();
          }}
        >
          <label>
            <input
              aria-label="跳到小节"
              type="number"
              min={1}
              max={project.measures}
              required
              value={barInput ?? here.bar}
              onChange={(event) => setBarInput(event.target.value)}
              onFocus={(event) => {
                setBarInput(String(here.bar));
                event.currentTarget.select();
              }}
              onBlur={() => setBarInput(undefined)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') event.currentTarget.blur();
              }}
            />
            小节 <b>{beatText(here.beatInBar)}</b> 拍
          </label>
          <small>
            {here.referenceBar !== null
              ? '对听第 ' + here.referenceBar + ' 小节'
              : '共 ' + project.measures + ' 小节'}
          </small>
        </form>
        <div className="lr-progress">
          <time>{timeText(here.scoreSeconds)}</time>
          <div className="lr-track">
            <div className="lr-rail">
              <div style={{ width: (100 * state.beat) / timeline.end + '%' }} />
              {marks.map((mark) => (
                <i
                  key={mark.id}
                  data-section={mark.point.section}
                  style={{ left: (100 * mark.point.beat) / timeline.end + '%' }}
                />
              ))}
            </div>
            <input
              type="range"
              aria-label="播放进度"
              aria-valuetext={markText(here)}
              min={0}
              max={timeline.end}
              step="0.01"
              value={state.beat}
              onChange={(event) => seek(Number(event.target.value))}
            />
          </div>
          <time>{timeText(timeline.clock.seconds(timeline.end))}</time>
        </div>
        {phrase ? (
          <button className="lr-clip" onClick={() => seek(position(), true)}>
            {clip?.loop ? '循环中' : '复听中'}
            <X size={15} />
          </button>
        ) : (
          <span className="lr-tempo">
            {project.timeSignature.join('/')} · ♩ {Math.round(project.tempo)}
          </span>
        )}
      </footer>
    </main>
  );
}
