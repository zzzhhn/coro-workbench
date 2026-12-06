import { arrangementMethods, type ArrangementEngine } from '../lib/arrangementEngines';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, LockSimple, MusicNotes, Play, Sparkle, Stop, X } from '@phosphor-icons/react';
import Modal from './Modal';
import type { ArrangementOptions, MeasureLock, ScorePart, ScoreProject } from '../lib/types';
import {
  arrangementLeadChoices, changeArrangementLead, changeArrangementMethod, initialArrangementOptions,
  isSourceChant, preferredArrangementLead, recommendArrangementMethod,
} from '../lib/arrangementDefaults';
import { chantSourceOptions, defaultChantSelection } from '../lib/arrangeSourceChant';
import { vpSources } from '../lib/arrangeVocalPercussion';
import { PlaybackEngine } from '../lib/audio';
import { notesWithActiveDynamics } from '../lib/dynamics';
import { beatsPerBar } from '../lib/music';
import { vocalPhrases } from '../lib/vocalBreathing';
import './arrangement-controls.css';
import './arrange-method.css';
import './workflows.css';

const presets = [
  {
    id: 'solo-satb',
    label: 'Solo + SATB',
    sub: '主唱 · 女高 · 女低 · 男高 · 男低',
  },
  {
    id: 'satb',
    label: '混声 SATB',
    sub: '女高 · 女低 · 男高 · 男低',
  },
  {
    id: 'ssaa',
    label: '女声 SSAA',
    sub: '女高 I · 女高 II · 女低 I · 女低 II',
  },
  {
    id: 'ttbb',
    label: '男声 TTBB',
    sub: '男高 I · 男高 II · 男低 I · 男低 II',
  },
] as const;

export function leadPreviewExcerpt(project: ScoreProject, part: ScorePart) {
  const [phrase] = vocalPhrases(part.notes, project.tempo);
  if (!phrase) return undefined;
  const { start } = phrase;
  // Play the first phrase up to ten seconds, with no opening or trailing count-in.
  const end = Math.min(phrase.end, start + (10 * project.tempo) / 60);
  const notes = notesWithActiveDynamics(part)
    .filter((note) => note.midi !== null && note.velocity > 0 && note.start >= start && note.start < end)
    .map((note) => ({ ...note, start: note.start - start, duration: Math.min(note.duration, end - note.start) }));
  const pedals = (intervals: ScorePart['pedals']) => intervals
    ?.filter((interval) => interval.end > start && interval.start < end)
    .map((interval) => ({ start: Math.max(interval.start, start) - start, end: Math.min(interval.end, end) - start }));
  const stopBeat = end - start + (0.25 * project.tempo) / 60;
  const excerpt: ScoreProject = {
    version: project.version,
    id: project.id,
    title: project.title,
    composer: project.composer,
    tempo: project.tempo,
    timeSignature: project.timeSignature,
    key: project.key,
    measures: Math.floor(stopBeat / beatsPerBar(project)) + 1,
    parts: [{
      ...part,
      notes,
      muted: false,
      solo: false,
      volume: part.volume || 0.8,
      pedals: pedals(part.pedals),
      pedalSustain: pedals(part.pedalSustain),
    }],
    chords: [],
    source: { kind: project.source.kind, warnings: [] },
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  return { project: excerpt, stopBeat };
}

export default function ArrangeDialog({
  project,
  current,
  initialOptions,
  focusLocks,
  initialLockRange,
  onClose,
  onArrange,
  onLocksChange,
}: {
  project: ScoreProject;
  current?: ScoreProject;
  initialOptions?: ArrangementOptions;
  focusLocks?: boolean;
  initialLockRange?: MeasureLock;
  onClose: () => void;
  onArrange: (options: ArrangementOptions) => void;
  onLocksChange?: (locks: MeasureLock[]) => void;
}) {
  const [locks, setLocks] = useState<MeasureLock[]>(current?.arrangement?.locks ?? []);
  const previous = initialOptions ?? current?.arrangement?.options ?? project.arrangement?.options;
  const leadChoices = useMemo(() => arrangementLeadChoices(project), [project]);
  const recommended = useMemo(() => preferredArrangementLead(project), [project]);
  const [options, setOptions] = useState(() => initialArrangementOptions(project, recommended, previous, locks.length > 0));
  const [followRecommendation, setFollowRecommendation] = useState(previous?.preset !== 'solo-satb');
  const measureCount = current?.measures ?? project.measures;
  const [firstBar, setFirstBar] = useState(String(initialLockRange?.first ?? 1));
  const [lastBar, setLastBar] = useState(String(initialLockRange?.last ?? Math.min(4, measureCount)));
  const [lockError, setLockError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const previewEngine = useRef<PlaybackEngine | undefined>(undefined);
  const stopPreview = useRef<(() => void) | undefined>(undefined);
  const firstLockInput = useRef<HTMLInputElement>(null);
  const presetGroupId = useId();
  const methodHelpId = useId();
  const lockHelpId = useId();
  const lockErrorId = useId();
  const locked = locks.length > 0;
  const soloChoir = options.preset === 'solo-satb';
  const drums = vpSources(project);
  useLayoutEffect(() => {
    if (focusLocks) firstLockInput.current?.focus();
  }, [focusLocks]);
  useLayoutEffect(() => {
    const stopWhenHidden = () => {
      if (!document.hidden) return;
      stopPreview.current?.();
      previewEngine.current?.handlePageHidden();
    };
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden);
      stopPreview.current = undefined;
      previewEngine.current?.dispose();
      previewEngine.current = undefined;
    };
  }, []);
  const changeLocks = (next: MeasureLock[]) => {
    setLocks(next);
    setLockError('');
    onLocksChange?.(next);
  };
  const addLock = () => {
    const first = Number(firstBar);
    const last = Number(lastBar);
    if (
      !firstBar.trim() ||
      !lastBar.trim() ||
      !Number.isInteger(first) ||
      !Number.isInteger(last) ||
      first < 1 ||
      last > measureCount ||
      first > last
    ) {
      setLockError(`请输入 1 至 ${measureCount} 的完整小节范围，起点不能晚于终点。`);
      return;
    }
    if (locks.some((lock) => first <= lock.last && last >= lock.first)) {
      setLockError('这段与已锁定的小节重叠，请调整范围。');
      return;
    }
    const currentOptions = current?.arrangement?.options;
    if (
      currentOptions &&
      (options.preset !== currentOptions.preset ||
        options.transpose !== currentOptions.transpose ||
        options.leadPartId !== currentOptions.leadPartId ||
        String(options.divisi ?? []) !== String(currentOptions.divisi ?? []) ||
        Boolean(options.vpSourceId) !== Boolean(currentOptions.vpSourceId))
    ) {
      setLockError('锁定前，请将编制、主旋律和移调恢复为当前版本设置。');
      return;
    }
    changeLocks([...locks, { first, last }].sort((a, b) => a.first - b.first));
  };
  const lead = options.leadPartId
    ? leadChoices.find((part) => part.id === options.leadPartId)
    : recommended;
  const recommendation = useMemo(() => recommendArrangementMethod(project, lead), [project, lead]);
  const previewAvailable = lead?.notes.some((note) => note.midi !== null && note.velocity > 0) ?? false;
  const togglePreview = async () => {
    if (stopPreview.current) {
      stopPreview.current();
      return;
    }
    if (!lead) return;
    const excerpt = leadPreviewExcerpt(project, lead);
    if (!excerpt) return;
    const engine = previewEngine.current ??= new PlaybackEngine();
    let started = false;
    const finish = () => {
      stopPreview.current = undefined;
      unsubscribe();
      engine.onOutputProblem = undefined;
      engine.pause();
      setPreviewing(false);
    };
    const unsubscribe = engine.subscribe(({ playing, beat }) => {
      if (playing) started = true;
      if (stopPreview.current === finish && started && beat >= excerpt.stopBeat) finish();
    });
    stopPreview.current = finish;
    setPreviewError('');
    setPreviewing(true);
    const fail = (message: string) => {
      if (stopPreview.current !== finish) return;
      finish();
      setPreviewError(message);
    };
    engine.onOutputProblem = fail;
    try {
      await engine.play(excerpt.project, {
        mode: 'score', startBeat: 0, loop: false, loopStart: 0, loopEnd: excerpt.stopBeat,
        metronome: false, countIn: false,
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : '试听未能开始，请重试。');
    }
  };
  const chantOptions = useMemo(() => chantSourceOptions(project, lead?.id), [project, lead?.id]);
  const selectedSources = (options.accompanimentIds ?? []).filter((id) =>
    chantOptions.some((option) => option.id === id),
  );
  const bass = selectedSources.includes(options.bassPartId ?? '')
    ? options.bassPartId
    : chantOptions.filter((option) => selectedSources.includes(option.id)).at(-1)?.id;
  const engine = options.engine ?? 'v2';
  const sourceChant = soloChoir && isSourceChant(engine);
  const grooveParts = leadChoices.filter((part) => part.id !== lead?.id);
  const grooveBass = grooveParts.find(part => part.id === options.bassPartId)
    ?? grooveParts.find(part => part.role === 'bass');
  const chantBlocked = sourceChant && !bass;
  const sourceName = (id: string) => chantOptions.find(option => option.id === id)?.label;
  const methodDescription: Record<ArrangementEngine, string> = {
    v2: project.chords.some(chord => chord.pitches.length)
      ? '保留主旋律，沿用谱上的和弦标记来配合唱。'
      : '保留主旋律，根据旋律和调性为合唱配和声。',
    'written-choir': '沿用现有合唱谱，保留主唱、分部和每条声线。',
    'source-chant': '把原谱和声写成四声部的长音吟唱。',
    'open-chant': '沿用原谱和声，舒展上声部，间奏交替接句。',
    lyrical: '合唱在主唱的换气处接句，随段落渐次展开。',
    'jazz-ballad': '用爵士和声音色、错落的起音和尾声托住主唱。',
    groove: grooveBass ? `沿着「${grooveBass.name}」的低音走向编写合唱律动。` : '以低音的节奏带动合唱衬底。',
  };
  const updateMethod = (nextEngine: ArrangementEngine) => {
    setFollowRecommendation(false);
    const selection = isSourceChant(nextEngine)
      ? {
        ...(sourceChant && selectedSources.length
          ? { accompanimentIds: selectedSources, bassPartId: bass }
          : defaultChantSelection(project, lead?.id)),
        sourceInterludes: sourceChant ? options.sourceInterludes : 'compact' as const,
      }
      : nextEngine === 'groove' ? { bassPartId: grooveBass?.id } : {};
    setOptions(changeArrangementMethod(options, { ...selection, engine: nextEngine }));
  };
  const customizeMethod = (change: Partial<ArrangementOptions>) => {
    setFollowRecommendation(false);
    setOptions({ ...options, ...change });
  };
  const updateLead = (leadPartId: string) => {
    stopPreview.current?.();
    setPreviewError('');
    const nextLead = leadChoices.find(part => part.id === leadPartId);
    if (nextLead) setOptions(changeArrangementLead(project, options, nextLead, followRecommendation));
  };
  const updatePreset = (preset: ArrangementOptions['preset']) => {
    const next = {
      ...options, preset, formPlan: undefined, divisi: undefined, vpSourceId: undefined,
      balladPhrasing: undefined, percussion: preset !== 'solo-satb' && !soloChoir && options.percussion,
      harmonyTexture: undefined, bassContinuity: undefined, sopranoEnsemble: undefined, grooveHarmony: undefined,
      harmonyColours: undefined,
    };
    setOptions(preset === 'solo-satb' && lead
      ? changeArrangementLead(project, next, lead, followRecommendation)
      : next);
  };
  const generate = (variant = false) => {
    if (!lead || chantBlocked) return;
    stopPreview.current?.();
    const next = !soloChoir ? changeArrangementMethod(options, {})
      : sourceChant ? { ...options, accompanimentIds: selectedSources, bassPartId: bass } : options;
    onArrange(variant ? { ...next, variant: (options.variant ?? 0) + 1 } : next);
  };
  const close = () => {
    stopPreview.current?.();
    onClose();
  };
  return (
    <Modal title="阿卡贝拉编配" onClose={close} wide>
      <div className="workflow workflow-arrange">
        <fieldset className="arrange-presets">
          <legend>合唱编制</legend>
          <div className="preset-grid">
            {presets.map((preset) => (
              <label key={preset.id} className={`preset ${preset.id === options.preset ? 'selected' : ''}`}>
                <input
                  type="radio"
                  name={presetGroupId}
                  checked={preset.id === options.preset}
                  aria-describedby={locked ? lockHelpId : undefined}
                  disabled={locked && preset.id !== options.preset}
                  onChange={() => updatePreset(preset.id)}
                />
                <strong>{preset.label}</strong>
                <small>{preset.sub}</small>
                {preset.id === options.preset && <Check className="preset-check" size={18} weight="bold" aria-hidden="true" />}
              </label>
            ))}
          </div>
        </fieldset>
        {leadChoices.length > 0 ? (
          <div className="arrange-lead-controls">
            <label className="field-label">
              主旋律来自
              <select
                value={lead?.id ?? ''}
                disabled={locked}
                aria-describedby={locked ? lockHelpId : undefined}
                onChange={(event) => updateLead(event.target.value)}
              >
                {!lead && <option value="" disabled>请选择主旋律</option>}
                {leadChoices.map((part) => (
                  <option key={part.id} value={part.id}>
                    {part.name}{part.id === recommended?.id ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="secondary-button" disabled={!previewAvailable} onClick={() => void togglePreview()}>
              {previewing ? <Stop size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
              {previewing ? '停止试听' : '试听主旋律'}
            </button>
          </div>
        ) : (
          <p className="workflow-status" role="status">
            原曲需要至少一个可选的有音高声部，才能生成合唱谱。
          </p>
        )}
        {previewError && <p className="workflow-status arrange-preview-error" role="alert">{previewError}</p>}
        {soloChoir && lead && (
          <div className="arrange-method">
            <label className="field-label">
              编配方式
              <select
                value={engine}
                aria-describedby={methodHelpId}
                onChange={event => updateMethod(event.target.value as ArrangementEngine)}
              >
                {Object.entries(arrangementMethods).filter(([id]) => id !== 'written-choir').map(([id, label]) => (
                  <option key={id} value={id} disabled={!chantOptions.length && isSourceChant(id as ArrangementEngine)}>
                    {label}{id === (recommendation.engine ?? 'v2') ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div id={methodHelpId} className="arrange-method-help">
              <p className="workflow-status">{methodDescription[engine]}</p>
              {sourceChant && bass && <p className="workflow-status">{selectedSources.length === 1
                ? `和声与低音取自 ${sourceName(bass)}。`
                : `和声取自 ${selectedSources.map(sourceName).join('、')}，低音取自 ${sourceName(bass)}。`}</p>}
              {sourceChant && bass && options.sourceInterludes === 'compact' && (
                <p className="workflow-status">能保留主唱再入提示的长间奏会缩成可唱过渡。</p>
              )}
              <div aria-live="polite">
                {!followRecommendation && engine !== (recommendation.engine ?? 'v2') && (
                  <button className="text-button" type="button" onClick={() => {
                    setFollowRecommendation(true);
                    setOptions(changeArrangementMethod(options, recommendation));
                  }}>采用推荐方式</button>
                )}
              </div>
            </div>
          </div>
        )}
        <details className="workflow-details">
          <summary>{sourceChant ? '伴奏与编配设置' : '编配设置'}</summary>
          <div className="arrange-fields">
            {(!soloChoir || engine === 'groove') && <label>
              编配风格
              <select
                value={options.style}
                onChange={(event) =>
                  setOptions({ ...options, style: event.target.value as ArrangementOptions['style'] })
                }
              >
                <option value="pop">流行 · 律动衬底</option>
                <option value="choral">合唱 · 连贯长音</option>
                <option value="jazz">爵士 · 延伸和声</option>
              </select>
            </label>}
            {(!soloChoir || engine === 'groove' || engine === 'jazz-ballad' || options.vpSourceId) && <label>
              歌者难度
              <select
                value={options.difficulty}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    difficulty: event.target.value as ArrangementOptions['difficulty'],
                  })
                }
              >
                <option value="easy">入门 · 简化节奏</option>
                <option value="medium">常规 · 平衡表现力</option>
                <option value="advanced">进阶 · 更丰富的织体</option>
              </select>
            </label>}
            <label>
              整体移调
              <select
                value={options.transpose}
                disabled={locked}
                aria-describedby={locked ? lockHelpId : undefined}
                onChange={(event) => setOptions({ ...options, transpose: Number(event.target.value) })}
              >
                {Array.from({ length: 25 }, (_, i) => i - 12)
                  .concat(Math.abs(options.transpose) > 12 ? [options.transpose] : [])
                  .sort((a, b) => a - b)
                  .map((value) => (
                    <option key={value} value={value}>
                      {value === 0 ? '原调' : `${value > 0 ? '+' : ''}${value} 半音`}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {soloChoir && (sourceChant || engine !== 'v2' || options.formPlan) && (
            <div className="arrange-method-settings">
              {(options.engine === 'jazz-ballad' || options.engine === 'lyrical') && (
                <label className="chant-source">
                  <input
                    type="checkbox"
                    checked={options.balladPhrasing === 'source-phrases'}
                    onChange={(event) =>
                      customizeMethod({
                        balladPhrasing: event.target.checked ? 'source-phrases' : undefined,
                      })
                    }
                  />
                  随原谱伴奏安排呼吸与回应
                </label>
              )}
              {options.formPlan && (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setOptions({ ...options, formPlan: undefined })}
                >
                  改用自动段落计划
                </button>
              )}
              {options.engine === 'groove' && (
                <div className="chant-sources">
                  {!project.chords.length && project.source.kind !== 'audio' && (
                    <label className="chant-bass">
                      和声来源
                      <select aria-label="律动和声来源" value={options.grooveHarmony ?? ''}
                        onChange={e => customizeMethod({
                          grooveHarmony: (e.target.value || undefined) as ArrangementOptions['grooveHarmony'],
                          ...(e.target.value === 'source-plan' ? {} : { harmonyColours: undefined }),
                        })}>
                        <option value="">整小节推断</option>
                        <option value="written-blocks">键盘与低音确认小节内换和弦（实验）</option>
                        <option value="source-plan">原谱伴奏逐拍和声（实验）</option>
                      </select>
                    </label>
                  )}
                  {options.grooveHarmony === 'source-plan' && (
                    <label className="chant-bass">
                      伴奏色彩音
                      <select aria-label="伴奏色彩音" value={options.harmonyColours ?? ''}
                        onChange={e => customizeMethod({ harmonyColours: (e.target.value || undefined) as ArrangementOptions['harmonyColours'] })}>
                        <option value="">不加</option>
                        <option value="printed">内声部唱出九音、六音（实验）</option>
                        <option value="open">唱出，但不加与三音成半音的九音（实验）</option>
                      </select>
                    </label>
                  )}
                  <label className="chant-source">
                    <input
                      type="checkbox"
                      checked={!!options.groovePhrasing}
                      onChange={(event) =>
                        customizeMethod({ groovePhrasing: event.target.checked ? 'pulse' : undefined })
                      }
                    />
                    女高与低音随乐句变化
                  </label>
                  <label className="chant-source">
                    <input
                      type="checkbox"
                      checked={options.sopranoEnsemble === 'choir'}
                      onChange={(event) =>
                        customizeMethod({
                          sopranoEnsemble: event.target.checked ? 'choir' : undefined,
                        })
                      }
                    />
                    女高随合唱入拍
                  </label>
                  <label className="chant-source">
                    <input
                      type="checkbox"
                      checked={options.harmonyTexture === 'colored'}
                      onChange={(event) =>
                        customizeMethod({
                          harmonyTexture: event.target.checked ? 'colored' : undefined,
                        })
                      }
                    />
                    内声部随和弦换字
                  </label>
                  <label className="chant-source">
                    <input
                      type="checkbox"
                      checked={options.bassContinuity === 'chord'}
                      onChange={(event) =>
                        customizeMethod({
                          bassContinuity: event.target.checked ? 'chord' : undefined,
                        })
                      }
                    />
                    低音补满和弦空档
                  </label>
                  <label className="chant-bass">
                    低音取自
                    <select
                      aria-label="低音取自"
                      value={options.bassPartId ?? ''}
                      onChange={(event) =>
                        customizeMethod({ bassPartId: event.target.value || undefined })
                      }
                    >
                      <option value="">自动匹配低音声部</option>
                      {grooveParts.map((part) => (
                        <option key={part.id} value={part.id}>
                          {part.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {grooveParts.some(
                    (part) => part.role === 'instrument' && part.id !== options.bassPartId,
                  ) && <p>器乐动机来源（可选）</p>}
                  {grooveParts
                    .filter((part) => part.role === 'instrument' && part.id !== options.bassPartId)
                    .map((part) => (
                      <label key={part.id} className="chant-source">
                        <input
                          type="checkbox"
                          checked={options.accompanimentIds?.includes(part.id) ?? false}
                          onChange={(event) => {
                            const rest = (options.accompanimentIds ?? []).filter((id) => id !== part.id);
                            customizeMethod({
                              accompanimentIds: event.target.checked ? [...rest, part.id] : rest,
                            });
                          }}
                        />
                        {part.name}
                      </label>
                    ))}
                </div>
              )}
              {sourceChant && (
                <div className="chant-sources">
                  <p>和声来源（从原谱伴奏读取）</p>
                  {chantOptions.length === 0 && (
                    <p className="chant-empty">这份谱没有可用的伴奏声部，源谱吟唱无法使用。</p>
                  )}
                  {chantOptions.map((option) => (
                    <label key={option.id} className="chant-source">
                      <input
                        type="checkbox"
                        checked={selectedSources.includes(option.id)}
                        onChange={(event) => {
                          const next = event.target.checked
                            ? [...selectedSources, option.id]
                            : selectedSources.filter((id) => id !== option.id);
                          const ordered = chantOptions
                            .map((item) => item.id)
                            .filter((id) => next.includes(id));
                          customizeMethod({
                            accompanimentIds: ordered,
                            bassPartId: ordered.includes(options.bassPartId ?? '')
                              ? options.bassPartId
                              : ordered.at(-1),
                          });
                        }}
                      />
                      {option.label}
                    </label>
                  ))}
                  {selectedSources.length === 1 && (
                    <p>低音取自 {chantOptions.find((option) => option.id === selectedSources[0])?.label}</p>
                  )}
                  {selectedSources.length > 1 && (
                    <label className="chant-bass">
                      低音取自
                      <select
                        value={bass}
                        onChange={(event) => customizeMethod({ bassPartId: event.target.value })}
                      >
                        {chantOptions
                          .filter((option) => selectedSources.includes(option.id))
                          .map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.label}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  <label className="chant-bass">
                    内部间奏
                    <select
                      value={options.sourceInterludes ?? 'preserve'}
                      onChange={event => customizeMethod({
                        sourceInterludes: event.target.value as ArrangementOptions['sourceInterludes'],
                      })}
                    >
                      <option value="compact">紧凑 · 可唱过渡</option>
                      <option value="preserve">保留原谱长度</option>
                    </select>
                  </label>
                </div>
              )}
            </div>
          )}
          {soloChoir && (
            <fieldset className="arrange-divisi" disabled={locked}>
              <legend>声部分部</legend>
              {(['S', 'A', 'T', 'B'] as const).map((voice) => (
                <label key={voice}>
                  <input
                    type="checkbox"
                    checked={options.divisi?.includes(voice) ?? false}
                    onChange={(event) => {
                      const selected = new Set(options.divisi ?? []);
                      if (event.target.checked) selected.add(voice);
                      else selected.delete(voice);
                      setOptions({
                        ...options,
                        divisi: (['S', 'A', 'T', 'B'] as const).filter((item) => selected.has(item)),
                      });
                    }}
                  />
                  {voice}2
                </label>
              ))}
            </fieldset>
          )}
          <label className="toggle-row">
            <div>
              <MusicNotes size={22} />
              <div>
                <strong>加入人声打击乐</strong>
                <p>
                  {soloChoir
                    ? drums.length
                      ? '沿原谱鼓点编成单人 VP'
                      : '这份源谱缺少可用的打击乐轨'
                    : 'B / pf / ts 拟声音节，与主声部分开排练'}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              disabled={locked || (soloChoir && !drums.length)}
              checked={soloChoir ? !!options.vpSourceId : options.percussion}
              onChange={(event) =>
                setOptions({
                  ...options,
                  percussion: event.target.checked,
                  vpSourceId: soloChoir && event.target.checked ? drums[0]?.id : undefined,
                })
              }
            />
            <span className="toggle-visual" />
          </label>
          {soloChoir && options.vpSourceId && drums.length > 1 && (
            <label className="chant-bass">
              鼓点来源
              <select
                value={options.vpSourceId}
                onChange={(event) => setOptions({ ...options, vpSourceId: event.target.value })}
              >
                {drums.map((part) => (
                  <option key={part.id} value={part.id}>
                    {part.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </details>
        {chantBlocked && (
          <p className="workflow-status" role="status">
            请在伴奏设置中选择至少一个声部，或改用合唱配和声。
          </p>
        )}
        {current?.arrangement && onLocksChange && (
          <section className="arrange-locks" aria-label="锁定小节">
            <div className="arrange-locks-heading">
              <strong>
                <LockSimple size={16} /> 锁定小节
              </strong>
              {locked && (
                <button className="text-button" onClick={() => changeLocks([])}>
                  全部解锁
                </button>
              )}
            </div>
            <p id={lockHelpId}>
              {locked
                ? '已锁段落保留当前音符。调整间奏长度时，对应小节随原谱移动。更改编制、主旋律或移调前，请先解锁。'
                : '保留满意的段落，其余小节重新编配。起止小节均包含在内。'}
            </p>
            {locked && (
              <ul className="arrange-lock-list" aria-label="已锁定范围">
                {locks.map((lock) => (
                  <li key={`${lock.first}-${lock.last}`}>
                    <span>
                      第 {lock.first === lock.last ? lock.first : `${lock.first} 至 ${lock.last}`} 小节
                    </span>
                    <button
                      aria-label={`解锁第 ${lock.first} 至 ${lock.last} 小节`}
                      onClick={() => changeLocks(locks.filter((item) => item !== lock))}
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div
              className="arrange-lock-editor"
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addLock();
                }
              }}
            >
              <label>
                起始小节
                <input
                  ref={firstLockInput}
                  type="number"
                  min={1}
                  max={measureCount}
                  step={1}
                  value={firstBar}
                  aria-invalid={Boolean(lockError)}
                  aria-describedby={lockError ? lockErrorId : lockHelpId}
                  onChange={(event) => {
                    setFirstBar(event.target.value);
                    setLockError('');
                  }}
                />
              </label>
              <span aria-hidden="true">至</span>
              <label>
                结束小节
                <input
                  type="number"
                  min={1}
                  max={measureCount}
                  step={1}
                  value={lastBar}
                  aria-invalid={Boolean(lockError)}
                  aria-describedby={lockError ? lockErrorId : lockHelpId}
                  onChange={(event) => {
                    setLastBar(event.target.value);
                    setLockError('');
                  }}
                />
              </label>
              <button className="secondary-button" onClick={addLock}>
                <LockSimple size={15} /> 锁定
              </button>
            </div>
            {lockError && (
              <p className="arrange-lock-error" id={lockErrorId} role="alert">
                {lockError}
              </p>
            )}
          </section>
        )}
        <div className="modal-actions arrange-actions">
          <button className="secondary-button" onClick={close}>
            返回总谱
          </button>
          {sourceChant && (
            <button
              className="secondary-button"
              disabled={!lead || chantBlocked}
              onClick={() => generate(true)}
            >
              <Sparkle size={17} /> 生成变体
            </button>
          )}
          <button className="primary-button" disabled={!lead || chantBlocked} onClick={() => generate()}>
            {current?.arrangement || initialOptions ? '重新生成编配' : '生成阿卡贝拉谱'}{' '}
            <ArrowRight size={18} />
          </button>
        </div>
      </div>
    </Modal>
  );
}
