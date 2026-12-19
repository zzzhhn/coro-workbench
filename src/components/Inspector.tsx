import { FieldSelect } from './rehearsal/GlideSelect';
import { canSpeak, hasPitch, isVocalStaff } from '../lib/vocalDelivery';
import { lyricReadings } from '../lib/lyricReadings';
import {
  CaretDown,
  CaretUp,
  CheckCircle,
  Copy,
  MusicNote,
  NotePencil,
  SpeakerHigh,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import type { NoteEvent, ScorePart, ScoreProject } from '../lib/types';
import type { ReviewIssue } from '../lib/noteInput';
import type { Selection } from '../lib/editor';
import { beatsPerBar, pitchName } from '../lib/music';
import { inspectArrangement } from '../lib/arrange';
import { isRecognizedLeadEvent } from '../lib/leadEventIdentity';
import { ReviewNoteQueue } from './rehearsal/flow/ReviewNoteQueue';
import { playbackMenu } from '../lib/instruments';

export const durationOptions = [
  { value: 4, label: '全音符', symbol: '𝅝' },
  { value: 3, label: '附点二分', symbol: '𝅗𝅥·' },
  { value: 2, label: '二分音符', symbol: '𝅗𝅥' },
  { value: 1.5, label: '附点四分', symbol: '♩·' },
  { value: 1, label: '四分音符', symbol: '♩' },
  { value: 0.75, label: '附点八分', symbol: '♪·' },
  { value: 0.5, label: '八分音符', symbol: '♪' },
  { value: 0.25, label: '十六分音符', symbol: '♬' },
  { value: 0.125, label: '三十二分音符', symbol: '1/32' },
  { value: 0.0625, label: '六十四分音符', symbol: '1/64' },
  { value: 1 / 3, label: '八分三连音', symbol: '3' },
];

export const durationGlyphs: Record<number, string> = {
  4: '\ue1d2',
  2: '\ue1d3',
  1: '\ue1d5',
  0.5: '\ue1d7',
  0.25: '\ue1d9',
};

interface Props {
  onDismiss?: () => void;
  project: ScoreProject;
  selection?: Selection;
  part: ScorePart;
  tab: 'note' | 'check';
  onTabChange: (tab: 'note' | 'check') => void;
  onChangeNote: (patch: Partial<NoteEvent>) => void;
  graceEdit?: {label:string;onClick:()=>void};
  onChangePart: (patch: Partial<ScorePart>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onAudition: (midi: number, delivery?: NoteEvent['vocalDelivery']) => void;
  onSelect: (selection: Selection) => void;
  reviewQueue: ReviewIssue[];
  reviewPosition: number;
  onReviewLocate: (issue: ReviewIssue) => void;
  onReviewListen: (part: ScorePart, midi: number, delivery?: NoteEvent['vocalDelivery']) => void;
  /** Commit the syllable and move to the next/previous sung note (lyric flow). */
  onLyricStep?: (text: string, direction: 1 | -1) => void;
}

export default function Inspector({
  onDismiss,
  project,
  selection,
  part,
  tab,
  onTabChange: setTab,
  onChangeNote,
  graceEdit,
  onChangePart,
  onDelete,
  onDuplicate,
  onAudition,
  onSelect, reviewQueue, reviewPosition, onReviewLocate, onReviewListen,
  onLyricStep,
}: Props) {
  const note = selection ? part.notes.find((note) => note.id === selection.noteId) : undefined;
  const [lyric, setLyric] = useState(note?.lyric ?? '');
  useEffect(() => setLyric(note?.lyric ?? ''), [note?.id, note?.lyric]);
  const [reading, setReading] = useState(note?.lyricReading ?? '');
  useEffect(() => setReading(note?.lyricReading ?? ''), [note?.id, note?.lyricReading]);
  const guide = useMemo(() => lyricReadings(part.notes), [part.notes]);
  const duration = note
    ? durationOptions.find((option) => Math.abs(option.value - note.duration) < 0.001)
    : undefined;
  const outOfRange = project.parts.flatMap((part) =>
    part.range
      ? part.notes
          .filter((note) => hasPitch(note) && (note.midi < part.range![0] || note.midi > part.range![1]))
          .map((note) => ({ part, note }))
      : [],
  );
  const liveInspection = useMemo(
    () => (project.arrangement ? inspectArrangement(project) : undefined),
    [project],
  );
  const warnings = [
    ...new Set([
      ...(project.arrangement?.report.warnings ?? []).filter(
        (warning) => !liveInspection || !warning.includes('连续乐句超过'),
      ),
      ...(liveInspection?.warnings ?? []),
      ...project.source.warnings,
    ]),
  ];
  const pitches = part.notes.filter(hasPitch).map(note => note.midi);
  const sounds = playbackMenu(part);
  const keyBase = note?.midi !== null && note?.midi !== undefined ? Math.floor(note.midi / 12) * 12 : 60;
  return (
    <aside id="score-inspector" className="inspector" aria-label="乐谱检查器">
      {onDismiss && <button className="inspector-mobile-close" aria-label="关闭编辑面板" onClick={onDismiss}><X size={20} /></button>}
      <div className="inspector-tabs" role="tablist" aria-label="属性面板">
        <button role="tab" aria-selected={tab === 'note'} onClick={() => setTab('note')}>
          音符与声部
        </button>
        <button role="tab" aria-selected={tab === 'check'} onClick={() => setTab('check')}>
          校对 <span>{reviewQueue.length || ''}</span>
        </button>
      </div>
      <div className="inspector-content">
        {tab === 'check' ? (
          <>
            <div className="check-intro">
              <CheckCircle size={25} />
              <h3>排练前检查</h3>
              <p>自动检查能发现问题，但不能替代指挥与歌者的试听。</p>
            </div>
            <div className="check-metrics">
              <div>
                <strong>{reviewQueue.length}</strong>
                <span>当前可定位问题</span>
              </div>
              <div>
                <strong>{outOfRange.length}</strong>
                <span>声域外音符</span>
              </div>
            </div>
            <ReviewNoteQueue key={project.id} rows={reviewQueue} project={project} position={reviewPosition}
              onLocate={onReviewLocate} onListen={onReviewListen} onEdit={() => {
                setTab('note');
                requestAnimationFrame(() => document.querySelector<HTMLElement>('#score-inspector [aria-label="音符时值"]')?.focus());
              }}/>
            {liveInspection?.breathing && (
              <section className="breathing-check" aria-label="人声换气检查">
                <h4>连续乐句 · 按当前排练速度</h4>
                {liveInspection.breathing.map((voice) => (
                  <div key={voice.partId}>
                    <span>{project.parts.find((item) => item.id === voice.partId)?.shortName}</span>
                    <strong className={voice.phrasesOverTarget ? 'breathing-over' : ''}>
                      {voice.longestPhraseSeconds.toFixed(1)} 秒
                    </strong>
                    <small>目标 ≤ {voice.targetSeconds} 秒</small>
                  </div>
                ))}
                <p>
                  至少0.3秒无音才计为换气间隙。仅供排练提示，不代表每位歌者的气息能力；调快或调慢后会重新计算。
                </p>
              </section>
            )}
            {project.arrangement?.report.changes.map((change, index) => (
              <p key={index} className="check-change">
                <CheckCircle size={15} />
                {change}
              </p>
            ))}
            {project.source.detectedInstruments && project.source.detectedInstruments.length > 0 && (
              <section className="instrument-candidates">
                <h4>音色类别候选</h4>
                {project.source.detectedInstruments.map((candidate, index) => (
                  <div key={`${candidate.name}-${index}`}>
                    <span>{candidate.name}</span>
                    <small>激活 {candidate.confidence.toFixed(2)}</small>
                  </div>
                ))}
                <p>来自音频分类抽样，不代表已分离的声部或存在概率。</p>
              </section>
            )}
            {warnings.map((warning, index) => (
              <div className="check-warning" key={index}>
                <WarningCircle size={17} />
                <p>{warning}</p>
              </div>
            ))}
            <p className="subtle-note">
              置信分是模型内部得分，未经校准，不等于准确率。仪器标签同样只是候选。
            </p>
          </>
        ) : (
          <>
            <div className="inspector-label">
              <span>选中{note ? '音符' : '声部'}</span>
              <NotePencil size={16} />
            </div>
            {note ? (
              <>
                <div className="selected-pitch">
                  <div>
                    <h3>{note.midi === null ? '休止符' : note.vocalDelivery ? '念白' : pitchName(note.midi)}</h3>
                    <p>
                      {part.shortName} · 第 {Math.floor(note.start / beatsPerBar(project)) + 1} 小节 · 第{' '}
                      {+((note.start % beatsPerBar(project)) + 1).toFixed(3)} 拍
                    </p>
                  </div>
                  <button
                    className="icon-button"
                    aria-label="试听选中音符"
                    disabled={note.midi === null}
                    onClick={() => {
                      if (note.midi !== null) onAudition(note.midi, note.vocalDelivery);
                    }}
                  >
                    <SpeakerHigh size={21} />
                  </button>
                </div>
                {graceEdit && <button className="secondary-button" type="button" onClick={graceEdit.onClick}>{graceEdit.label}</button>}
                {canSpeak(note) && isVocalStaff(part) && (
                  <label className="field-label">
                    唱法
                    <FieldSelect aria-label="唱法" value={note.vocalDelivery ?? 'sung'}
                      onChange={event => onChangeNote({vocalDelivery: event.target.value === 'spoken' ? 'spoken' : undefined})}>
                      <option value="sung">按音高唱</option>
                      <option value="spoken">节奏念白</option>
                    </FieldSelect>
                  </label>
                )}
                {!note.vocalDelivery && <div className="pitch-adjust">
                  <button
                    onClick={() => onChangeNote({ midi: (note.midi ?? 60) - 1 })}
                    title="降低半音 (↓)"
                    aria-label="降低半音"
                  >
                    <CaretDown size={17} />
                  </button>
                  <span>{note.midi === null ? 'REST' : `MIDI ${note.midi}`}</span>
                  <button
                    onClick={() => onChangeNote({ midi: (note.midi ?? 60) + 1 })}
                    title="升高半音 (↑)"
                    aria-label="升高半音"
                  >
                    <CaretUp size={17} />
                  </button>
                </div>}
                {part.notes.filter(
                  (other) => other.midi !== null && Math.abs(other.start - note.start) < 0.001,
                ).length > 1 && (
                  <div className="chord-note-picker" aria-label="同起拍音符">
                    <span>同起拍叠音</span>
                    <div>
                      {part.notes
                        .filter((other) => other.midi !== null && Math.abs(other.start - note.start) < 0.001)
                        .map((other) => (
                          <button
                            key={other.id}
                            className={other.id === note.id ? 'selected' : ''}
                            onClick={() => onSelect({ partId: part.id, noteId: other.id })}
                            aria-label={`选择同拍音 ${other.vocalDelivery ? '念白' : pitchName(other.midi!)}`}
                          >
                            {other.vocalDelivery ? '念白' : pitchName(other.midi!)}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
                <label className="field-label">
                  时值
                  <FieldSelect
                    aria-label="音符时值"
                    value={duration?.value ?? note.duration}
                    onChange={(event) => onChangeNote({ duration: Number(event.target.value) })}
                  >
                    {!duration && <option value={note.duration}>{note.duration.toFixed(3)} 拍</option>}
                    {durationOptions.map((option) => (
                      <option key={option.label} value={option.value}>
                        {option.symbol}　{option.label}
                      </option>
                    ))}
                  </FieldSelect>
                </label>
                <label className="field-label">
                  绝对起拍 <span>从 0 计数</span>
                  <input
                    type="number"
                    min={0}
                    step={0.25}
                    value={note.start}
                    aria-label="音符起拍"
                    onChange={(event) => onChangeNote({ start: Number(event.target.value) })}
                  />
                </label>
                <label className="field-label">
                  歌词 / 拟声音节
                  <input
                    type="text"
                    aria-label="音符歌词"
                    value={lyric}
                    maxLength={80}
                    onChange={(event) => setLyric(event.target.value)}
                    onBlur={() => {
                      if (lyric !== (note.lyric ?? '')) onChangeNote({ lyric });
                    }}
                    onKeyDown={(event) => {
                      // Never steal keys from an IME composition (pinyin candidates use Space).
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (onLyricStep && (event.key === ' ' || event.key === 'Tab' || event.key === '-')) {
                        event.preventDefault();
                        const text = event.key === '-' ? `${lyric.replace(/-+$/, '')}-` : lyric;
                        onLyricStep(text, event.key === 'Tab' && event.shiftKey ? -1 : 1);
                        return;
                      }
                      if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                    }}
                    title="空格 / Tab：下一音符 · -：连字符并前进 · ⇧Tab：上一音符"
                    placeholder="例如：doo / 啦"
                  />
                </label>
                {note.lyric && (note.lyricReading || /[^\x00-\x7f]/.test(note.lyric)) && (
                  <label className="field-label">
                    歌词读音
                    <input type="text" aria-label="歌词读音" maxLength={160} value={reading}
                      placeholder={(!note.lyricReading && guide.get(note.id)) || '填写读音，留空恢复自动'}
                      title="可按实际唱法调整，清空恢复自动读音"
                      onChange={event => setReading(event.target.value)}
                      onBlur={() => {
                        const value = reading.trim() || undefined;
                        if (value !== note.lyricReading) onChangeNote({ lyricReading: value });
                      }}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') setReading(note.lyricReading ?? '');
                      }} />
                  </label>
                )}
                <div className="field-pair">
                  <label className="field-label">
                    力度
                    <FieldSelect
                      aria-label="音符力度"
                      value={note.dynamic ?? ''}
                      onChange={(event) =>
                        onChangeNote({ dynamic: (event.target.value as NoteEvent['dynamic']) || undefined })
                      }
                    >
                      <option value="">继承前一力度</option>
                      {['pp', 'p', 'mp', 'mf', 'f', 'ff'].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </FieldSelect>
                  </label>
                  <label className="field-label">
                    演奏法
                    <FieldSelect
                      aria-label="音符演奏法"
                      value={note.articulation ?? ''}
                      onChange={(event) =>
                        onChangeNote({
                          articulation: (event.target.value as NoteEvent['articulation']) || undefined,
                        })
                      }
                    >
                      <option value="">普通</option>
                      <option value="staccato">断奏</option>
                      <option value="tenuto">保持音</option>
                      <option value="accent">重音</option>
                      <option value="marcato">强重音</option>
                    </FieldSelect>
                  </label>
                </div>
                <div className="note-actions">
                  <button
                    className="secondary-button"
                    onClick={() => onChangeNote({ midi: note.midi === null ? 60 : null })}
                  >
                    {note.midi === null ? '还原为音符' : '转为休止符'}
                  </button>
                  <button
                    className="icon-button"
                    aria-label="复制音符"
                    title="复制音符"
                    onClick={onDuplicate}
                  >
                    <Copy size={17} />
                  </button>
                  <button
                    className="icon-button danger"
                    aria-label="删除音符"
                    title="删除音符 (Delete)"
                    onClick={onDelete}
                  >
                    <Trash size={17} />
                  </button>
                </div>
                {!note.vocalDelivery && <div className="piano-mini" aria-label="音高选择键盘">
                  {[0, 2, 4, 5, 7, 9, 11].map((pc, i) => (
                    <button
                      key={pc}
                      className={`piano-white ${note.midi === keyBase + pc ? 'active' : ''}`}
                      onClick={() => {
                        onChangeNote({ midi: keyBase + pc });
                        onAudition(keyBase + pc);
                      }}
                      aria-label={`设为 ${pitchName(keyBase + pc)}`}
                    >
                      <span>{['C', 'D', 'E', 'F', 'G', 'A', 'B'][i]}</span>
                    </button>
                  ))}
                  {[1, 3, 6, 8, 10].map((pc, i) => (
                    <button
                      key={pc}
                      className={`piano-black ${note.midi === keyBase + pc ? 'active' : ''}`}
                      style={{ left: `${[10.6, 24.9, 53.5, 67.8, 82.1][i]}%` }}
                      onClick={() => {
                        onChangeNote({ midi: keyBase + pc });
                        onAudition(keyBase + pc);
                      }}
                      aria-label={`设为 ${pitchName(keyBase + pc)}`}
                    />
                  ))}
                </div>}
                <div className="note-provenance">
                  <span>
                    {note.origin === 'transcribed'
                      ? '机器转谱'
                      : note.origin === 'arranged'
                        ? '编配生成'
                        : note.origin === 'demo'
                          ? '原创示例'
                          : isRecognizedLeadEvent(note) ? '记谱已编辑，音高与起止仍来自识别' : '手动编辑'}
                  </span>
                  {note.confidence !== undefined && <span>模型分 {Math.round(note.confidence * 100)}</span>}
                </div>
              </>
            ) : (
              <>
                <div className="part-overview">
                  <div className="part-symbol" style={{ background: `${part.color}15`, color: part.color }}>
                    <MusicNote size={27} />
                  </div>
                  <h3>{part.name}</h3>
                  <p>
                    {pitches.length} 个音符 ·{' '}
                    {pitches.length
                      ? `${pitchName(Math.min(...pitches))} – ${pitchName(Math.max(...pitches))}`
                      : '等待你的第一个音符'}
                  </p>
                </div>
                <label className="field-label">
                  声部名称
                  <input
                    aria-label="声部名称"
                    value={part.name}
                    onChange={(event) => onChangePart({ name: event.target.value })}
                  />
                </label>
                <label className="field-label">
                  谱号
                  <FieldSelect
                    aria-label="声部谱号"
                    value={part.clef}
                    onChange={(event) => onChangePart({ clef: event.target.value as ScorePart['clef'] })}
                  >
                    <option value="treble">高音谱号</option>
                    <option value="treble8">男高音谱号（高音下八度）</option>
                    <option value="bass">低音谱号</option>
                    <option value="alto">中音谱号</option>
                    <option value="percussion">打击乐谱号</option>
                  </FieldSelect>
                </label>
                <label className="field-label">
                  播放音色
                  <FieldSelect
                    aria-label="声部音色"
                    value={sounds.current}
                    onChange={(event) => {
                      const patch = sounds.options.find(item => item.value === event.target.value);
                      if (patch) onChangePart({ program: patch.program, instrument: patch.bank });
                    }}
                  >
                    {sounds.options.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </FieldSelect>
                </label>
                <label className="field-label">
                  音乐角色
                  <FieldSelect
                    aria-label="声部角色"
                    value={part.role}
                    onChange={(event) => onChangePart({ role: event.target.value as ScorePart['role'] })}
                  >
                    <option value="lead">主旋律</option>
                    <option value="harmony">和声</option>
                    <option value="bass">低音</option>
                    <option value="percussion">打击乐</option>
                    <option value="instrument">其他乐器</option>
                  </FieldSelect>
                </label>
                <p className="editor-hint">
                  <NotePencil size={17} />
                  点击音符可改音高、时值和歌词。写新音符时，打开「音符输入」。
                </p>
              </>
            )}
            {project.arrangement && (
              <div className="range-guide">
                <span>建议声域</span>
                <strong>
                  {part.range ? `${pitchName(part.range[0])} — ${pitchName(part.range[1])}` : '无固定音高'}
                </strong>
                <p>实际可唱性请与歌者确认，不仅取决于最高音和最低音。</p>
              </div>
            )}
          </>
        )}
      </div>
      <div className="inspector-bottom">
        <span>⌘ Z 撤销</span>
        <span>↑ ↓ 调整音高</span>
      </div>
    </aside>
  );
}
