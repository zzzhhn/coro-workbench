import { SettingSwitch } from './rehearsal/SquishSwitch';
import { FieldSelect } from './rehearsal/GlideSelect';
import { arrangementMethods, type ArrangementEngine } from '../lib/arrangementEngines';
import { reviewBranchNames } from '../lib/branchScoreReview';
import { writtenChoirAnswer, writtenChoirOptions } from '../lib/writtenChoir';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, LockSimple, MusicNotes, Play, Sparkle, Stop, X } from '@phosphor-icons/react';
import Modal from './Modal';
import type { ArrangementOptions, EnsembleProfile, MeasureLock, ScorePart, ScoreProject } from '../lib/types';
import { analyzeSong, choirFor, explainDraft, recommendDraft, savedChoir, smallChoir, upperMelody } from '../lib/arrangementAdvisor';
import { choirSize, recordingChoir, sameChoir } from '../lib/recordingChoir';
import { introChanges, recordingIntro } from '../lib/recordingIntro';
import { pairedStrums } from '../lib/sectionUnison';
import { sourceMeasureNumbers, proposeInterludeCuts } from '../lib/arrangementForm';
import { keyboardBreaks } from '../lib/keyboardInterludes';
import { ChoirSetup, ChoirRanges } from './ChoirSetup';
import { currentVocalLayers } from '../lib/independentVocals';
import {
  arrangementLeadChoices, changeArrangementLead, changeArrangementMethod, initialArrangementOptions,
  isSourceChant, preferredArrangementLead,
} from '../lib/arrangementDefaults';
import { chantSourceOptions, defaultChantSelection } from '../lib/arrangeSourceChant';
import { vpSources } from '../lib/arrangeVocalPercussion';
import { PlaybackEngine } from '../lib/audio';
import { notesWithActiveDynamics } from '../lib/dynamics';
import { beatsPerBar } from '../lib/music';
import { leadOwnershipForPart, noEligibleLeadMessage } from '../lib/leadOwnership';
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
  onArrange: (options: ArrangementOptions, automatic?: boolean) => void | Promise<void>;
  onLocksChange?: (locks: MeasureLock[]) => void;
}) {
  const [locks, setLocks] = useState<MeasureLock[]>(current?.arrangement?.locks ?? []);
  const previous = initialOptions ?? current?.arrangement?.options ?? project.arrangement?.options;
  const leadChoices = useMemo(() => arrangementLeadChoices(project), [project]);
  const recommended = useMemo(() => preferredArrangementLead(project), [project]);
  const likelyLeads = useMemo(() => {
    const ranked: ScorePart[] = [];
    while (ranked.length < Math.min(3,leadChoices.length)) {
      const next = preferredArrangementLead({ ...project,parts:leadChoices.filter(p=>!ranked.includes(p)) });
      if (!next) break;
      ranked.push(next);
    }
    return ranked;
  },[leadChoices,project]);
  const [lastChoir] = useState(savedChoir);
  const [profile,setProfile] = useState(() => previous ? choirFor(previous)
    : (recommended && recordingChoir(project,recommended)?.profile) ?? lastChoir ?? { ...smallChoir });
  const written = useMemo(() => writtenChoirOptions(project), [project]);
  const answer = useMemo(() => written && writtenChoirAnswer(project), [project, written]);
  const [options, setOptions] = useState<ArrangementOptions>(() => {
    if (!previous && written) return written;
    if (!previous && recommended) return recommendDraft(project,recommended,profile);
    const restored = initialArrangementOptions(project, recommended, previous, locks.length > 0);
    if (!previous) return restored;
    // A missing legacy switch was off when this version was made.
    return { ...previous, leadPartId: restored.leadPartId };
  });
  const [lengthChoice, setLengthChoice] = useState<'full'|'count'|'compact'>();
  const keepFull = lengthChoice === 'full';
  const [followRecommendation, setFollowRecommendation] = useState(!previous);
  const [confirmed, setConfirmed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [generationError,setGenerationError] = useState('');
  const measureCount = current?.measures ?? project.measures;
  const [firstBar, setFirstBar] = useState(String(initialLockRange?.first ?? 1));
  const [lastBar, setLastBar] = useState(String(initialLockRange?.last ?? Math.min(4, measureCount)));
  const [lockError, setLockError] = useState('');
  const [previewing, setPreviewing] = useState<'solo'|'band'>();
  const [previewError, setPreviewError] = useState('');
  const previewEngine = useRef<PlaybackEngine | undefined>(undefined);
  const stopPreview = useRef<(() => void) | undefined>(undefined);
  const firstLockInput = useRef<HTMLInputElement>(null);
  const methodHelpId = useId();
  const lockHelpId = useId();
  const lockErrorId = useId();
  const locked = locks.length > 0;
  const keeping = options.engine === 'written-choir';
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
        (profile.Solo !== (currentOptions.ensemble?.Solo ?? 1)) ||
        !!profile.Bar !== !!currentOptions.ensemble?.Bar ||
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
  const ownership = useMemo(() => lead && leadOwnershipForPart(project,lead.id,options.leadOwnershipPolicy), [project,lead,options.leadOwnershipPolicy]);
  const assignedLead = useMemo(() => lead && ownership ? { ...lead, notes:ownership.eligibleNotes } : lead, [lead,ownership]);
  const analysis = useMemo(() => lead && analyzeSong(project,lead), [project,lead]);
  const recommendation = useMemo(() => lead && recommendDraft(project,lead,profile,analysis), [project,lead,profile,analysis]);
  const cast = useMemo(() => lead && recordingChoir(project,lead), [project,lead]);
  const duets = useMemo(() => assignedLead && options.vocalWriting === 'ensemble-2' && !options.vocalSplit
    ? currentVocalLayers(project,assignedLead).filter(phrase => phrase.kind === 'duet').length : 0,
    [project, assignedLead, options.vocalWriting, options.vocalSplit]);
  const expanded = duets > 0 && !locked && followRecommendation && !!profile.VP && profile.Solo === 1 &&
    profile.S === 1 && profile.A === 1
    ? { ...profile, Solo:2 as const, S:2, A:2, VP:drums.length ? 1 as const : profile.VP } : undefined;
  const quality = project.source.analysis?.quality;
  const missedVocalCheck = project.source.kind === 'audio' && quality?.arrangementDraftVersion &&
    !project.source.analysis?.independentVocals && !options.vocalSplit &&
    (quality.foregroundStatus === 'unavailable' || quality.independentVocalStatus === 'unavailable');
  const confirmMaterial = !keeping && !!analysis?.uncertain && (!previous || previous.leadPartId !== lead?.id);
  const sourceMap = current && sourceMeasureNumbers(current);
  const lockedTail = locks.some(l => (sourceMap?.[l.last-1] ?? l.last) >
    (recommendation?.omitNarrationAfter ?? analysis?.tailEnd ?? project.measures));
  const narration = !lockedTail && options.vocalWriting === 'ensemble-2' && !options.grooveEndBar
    ? recommendation?.omitNarrationAfter : undefined;
  const possibleIntro = useMemo(() => lead && recommendation?.vocalWriting === 'ensemble-2'
    ? recordingIntro(project, lead, 'compact') : undefined, [project,lead,recommendation]);
  const repeat = possibleIntro?.repeat;
  const repeatLocked = repeat && locks.some(l => {
    const left = sourceMap?.[l.first-1] ?? l.first, right = sourceMap?.[l.last-1] ?? l.last;
    return left <= repeat.last && right >= repeat.first;
  });
  const opening = repeatLocked && possibleIntro?.empty ? {empty: possibleIntro.empty} : possibleIntro;
  const lockedIntro = (repeatLocked && !possibleIntro?.empty) || locks.some(l =>
    (sourceMap?.[l.first-1] ?? l.first) <= (opening?.empty ?? analysis?.intro ?? 0));
  const internal = useMemo(() => {
    if (!lead) return [];
    if (options.engine==='lyrical' && options.recordingFeel==='flowing' && options.balladPhrasing==='source-phrases')
      return keyboardBreaks(project,lead.id).map(p=>'第 '+(p.start/4+1)+' 至 '+p.end/4+' 小节钢琴间奏');
    if (!isSourceChant(options.engine)) return [];
    const bar = beatsPerBar(project);
    const retainedBars = Math.max(3, Math.min(5, Math.round(14*project.tempo/(bar*60))));
    return proposeInterludeCuts(project,{leadPartId:lead.id,retainedBars,minimumSilentBars:Math.max(6,retainedBars+2)})
      .filter(p => (p.end-p.start)*60/project.tempo>=15)
      .map(p => `第 ${1+p.start/bar} 至 ${p.end/bar} 小节间奏`);
  },[project,lead,options.engine,options.recordingFeel,options.balladPhrasing]);
  const useSuggested = (next: ArrangementOptions) => {
    setFollowRecommendation(true);
    const sameLead = next.leadPartId === lead?.id && next.vocalWriting === 'ensemble-2';
    const chosen = sameLead && (lengthChoice === 'compact' || repeatLocked) ? opening :
      sameLead && lengthChoice === 'count' && opening?.empty ? {empty:opening.empty} : next.recordingIntro;
    setOptions({ ...next, grooveEndBar: lockedTail || keepFull ? undefined : next.grooveEndBar,
      omitNarrationAfter: lockedTail || (sameLead && followRecommendation && narration && !options.omitNarrationAfter)
        ? undefined : next.omitNarrationAfter,
      trimIntroBars:lockedIntro || keepFull ? undefined : next.trimIntroBars,
      recordingIntro:lockedIntro || keepFull ? undefined : chosen,
      sourceInterludes:keepFull && next.sourceInterludes ? 'preserve' : next.sourceInterludes,
      ...(locked ? { divisi:options.divisi, vpSourceId:options.vpSourceId, percussion:options.percussion,
        transpose:options.transpose, vocalSplit:options.vocalSplit, upperMelody:options.upperMelody,
        sopranoRelay:options.sopranoRelay } : {}) });
  };
  const changeProfile = (value: EnsembleProfile) => {
    setProfile(value);
    if (lead && followRecommendation) useSuggested(recommendDraft(project,lead,value,analysis));
    else {
      const divisi = options.divisi?.filter(v=>value[v]>1);
      const vpSourceId = value.VP ? options.vpSourceId ?? drums[0]?.id : undefined;
      setOptions({ ...options, ensemble:value, divisi, vpSourceId, percussion:!!vpSourceId,
        assignGroupResponse:value.Solo === 2 ? undefined : options.assignGroupResponse,
        vocalSplit:divisi?.includes('S') ? options.vocalSplit : undefined,
        sopranoRelay:divisi?.includes('S') ? options.sopranoRelay : undefined });
    }
  };
  const useChoir = (value: EnsembleProfile) => {
    if (!lead || locked) return;
    const chosen = { ...value, ranges: profile.ranges };
    setProfile(chosen);
    useSuggested(recommendDraft(project,lead,chosen,analysis));
  };
  const previewAvailable = assignedLead?.notes.some((note) => note.midi !== null && note.velocity > 0) ?? false;
  const togglePreview = async (withBand = false) => {
    const mode = withBand ? 'band' : 'solo';
    if (stopPreview.current) {
      stopPreview.current();
      if (previewing === mode) return;
    }
    const previewLead = withBand ? lead : assignedLead;
    if (!previewLead) return;
    const top = options.upperMelody || options.vocalSplit ? { ...previewLead, notes:upperMelody(previewLead) } : previewLead;
    const excerpt = leadPreviewExcerpt(project, top);
    if (!excerpt) return;
    if (withBand) {
      const start = vocalPhrases(top.notes,project.tempo)[0].start;
      const stop = start + Math.min(10*project.tempo/60,project.measures*beatsPerBar(project)-start);
      excerpt.stopBeat = stop-start;
      excerpt.project.measures = Math.ceil(excerpt.stopBeat/beatsPerBar(project));
      excerpt.project.parts = project.parts.map(p => ({ ...p, muted:false, solo:false, pedals:undefined, pedalSustain:undefined,
        notes:notesWithActiveDynamics(p).filter(n=>n.start<stop && n.start+n.duration>start)
          .map(n=>({...n,start:Math.max(0,n.start-start),duration:Math.min(stop,n.start+n.duration)-Math.max(start,n.start)})) }));
    }
    const engine = previewEngine.current ??= new PlaybackEngine();
    let started = false;
    const finish = () => {
      stopPreview.current = undefined;
      unsubscribe();
      engine.onOutputProblem = undefined;
      engine.pause();
      setPreviewing(undefined);
    };
    const unsubscribe = engine.subscribe(({ playing, beat }) => {
      if (playing) started = true;
      if (stopPreview.current === finish && started && (!playing || beat >= excerpt.stopBeat)) finish();
    });
    stopPreview.current = finish;
    setPreviewError('');
    setPreviewing(mode);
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
  // A drum fade isn't an instruction to discard the rest of a recording.
  // Use only the actual cut offered by the recommendation on this source.
  const tail = engine==='groove' && !lockedTail ? options.grooveEndBar ?? recommendation?.grooveEndBar : undefined;
  const intro = !lockedIntro && !opening ? options.trimIntroBars ?? recommendation?.trimIntroBars : undefined;
  const repeatBars = !lockedIntro && opening?.repeat ? opening.repeat.last - opening.repeat.first + 1 : 0;
  const countOnly = !!(repeatBars && opening?.empty);
  const cuts = [intro && `省略重复前奏第 1 至 ${intro} 小节`,
    ...(!lockedIntro && opening ? repeatBars ? [`前奏缩至 ${repeatBars} 小节`] : introChanges(opening) : []),
    ...internal.map(span=>'精简'+span), tail && `唱至第 ${tail} 小节`].filter(Boolean);
  const compact = !!(options.grooveEndBar || options.trimIntroBars || options.recordingIntro || (internal.length && options.sourceInterludes==='compact'));
  const keepIntro = countOnly && !!options.recordingIntro && !options.recordingIntro.repeat;
  const chooseLength = (value:'full'|'count'|'compact') => {
    setLengthChoice(value);
    const shorten = value !== 'full';
    setOptions({ ...options, grooveEndBar:shorten ? tail : undefined, trimIntroBars:shorten ? intro : undefined,
      recordingIntro:shorten && !lockedIntro && opening ? value === 'count' ? {empty:opening.empty} : opening : undefined,
      sourceInterludes:sourceChant || internal.length ? (shorten ? 'compact':'preserve') : undefined });
  };
  const grooveParts = leadChoices.filter((part) => part.id !== lead?.id);
  const grooveBass = grooveParts.find(part => part.id === options.bassPartId)
    ?? grooveParts.find(part => part.role === 'bass');
  const chantBlocked = sourceChant && !bass;
  const sourceName = (id: string) => chantOptions.find(option => option.id === id)?.label;
  const methodDescription: Record<ArrangementEngine, string> = {
    'written-choir': '沿用现有合唱谱，保留主唱、分部和每条声线。',
    v2: project.chords.some(chord => chord.pitches.length)
      ? '保留主旋律，沿用谱上的和弦标记来配合唱。'
      : '保留主旋律，根据旋律和调性为合唱配和声。',
    'source-chant': '把原谱和声写成四声部的长音吟唱。',
    'open-chant': '沿用原谱和声，舒展上声部，间奏交替接句。',
    lyrical: '合唱在主唱的换气处接句，随段落渐次展开。',
    'jazz-ballad': '用爵士和声音色、错落的起音和尾声托住主唱。',
    groove: grooveBass ? `沿着「${grooveBass.name}」的低音走向编写合唱律动。` : '以低音的节奏带动合唱衬底。',
  };
  const updateMethod = (nextEngine: ArrangementEngine) => {
    setFollowRecommendation(false);
    if (nextEngine === 'written-choir' && written) return setOptions(written);
    const selection = isSourceChant(nextEngine)
      ? {
        ...(sourceChant && selectedSources.length
          ? { accompanimentIds: selectedSources, bassPartId: bass }
          : defaultChantSelection(project, lead?.id)),
        sourceInterludes: sourceChant ? options.sourceInterludes : keepFull ? 'preserve' as const : 'compact' as const,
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
    setConfirmed(false);
    if (nextLead && followRecommendation && soloChoir) {
      const nextCast = cast && !locked && sameChoir(profile,cast.profile) ? recordingChoir(project,nextLead) : undefined;
      const value = nextCast ? { ...nextCast.profile, ranges:profile.ranges } : profile;
      setProfile(value);
      useSuggested(recommendDraft(project,nextLead,value));
    } else if (nextLead) setOptions(changeArrangementLead(project, options, nextLead, false));
  };
  const updatePreset = (preset: ArrangementOptions['preset']) => {
    if (preset==='solo-satb' && lead) { useSuggested(recommendDraft(project,lead,profile)); return; }
    const next = {
      ...options, preset, formPlan: undefined, divisi: undefined, vpSourceId: undefined,
      policy:undefined,ensemble:undefined,upperMelody:undefined,trimIntroBars:undefined,recordingIntro:undefined,
      balladPhrasing: undefined, percussion: preset !== 'solo-satb' && !soloChoir && options.percussion,
      harmonyTexture: undefined, bassContinuity: undefined, sopranoEnsemble: undefined, grooveHarmony: undefined,
      harmonyColours: undefined, bassDevelopment: undefined, vocalSplit: undefined,
      sopranoRelay: undefined, grooveEndBar: undefined, omitNarrationAfter: undefined,
    };
    setFollowRecommendation(false);
    setOptions(next);
  };
  const blocked = busy || (keeping ? !written || (!!options.variant && !answer) :
    !lead || !!ownership?.choiceError || (!!ownership?.omittedNoteIds.size && !previewAvailable) || chantBlocked || (confirmMaterial && !confirmed));
  const generate = async (variant = false) => {
    if (blocked) return;
    stopPreview.current?.();
    const next = !soloChoir ? changeArrangementMethod(options, {})
      : sourceChant ? { ...options, accompanimentIds: selectedSources, bassPartId: bass } : options;
    setBusy(true);
    setGenerationError('');
    try {
      const resolved = !keeping && soloChoir && (next.policy || next.ensemble || !previous) ? { ...next, ensemble:profile,
        upperMelody: analysis?.layered && !next.vocalSplit ? true : undefined } : next;
      await onArrange(variant ? { ...resolved, variant:(options.variant ?? 0)+1 } : resolved, !keeping && followRecommendation && !variant);
    } catch (error) { setGenerationError(error instanceof Error ? error.message : '未能生成，请检查设置。'); }
    finally { setBusy(false); }
  };
  const close = () => {
    stopPreview.current?.();
    onClose();
  };
  return (
    <Modal title="阿卡贝拉编配" onClose={close} wide>
      <div className="workflow workflow-arrange" aria-busy={busy} inert={busy}>
        {keeping ? <section className="choir-advice">
          <div>
            <strong>沿用原编配 · {project.parts.length} 行分谱</strong>
            {recommendation && !locked && <button className="text-button" onClick={()=>useSuggested(recommendation)}>重新写伴唱</button>}
          </div>
          <p>{project.parts.map(part => part.shortName || part.name).join(' · ')}</p>
          {!written && <p role="alert">原谱声部已变化，请核对各声部的音乐角色。</p>}
          {written && (answer || !!options.variant) && <label className="choir-form">
            <SettingSwitch checked={!!options.variant}
              onChange={checked =>setOptions({...written,variant:checked ? 1 : undefined})}/>
            错开重复句的换音
          </label>}
          <p>{options.variant ? answer?.reason ?? '接唱句已变化，请取消勾选以保留原谱。' : '保留原谱的音高、节奏和分部。'}</p>
        </section> : <>
        <div className="choir-song">
          <div><strong>{project.title}</strong><small>{project.measures} 小节 · {project.timeSignature.join('/')} · {Math.round(project.tempo)} BPM</small></div>
          <FieldSelect aria-label="合唱编制" disabled={locked} value={options.preset}
            onChange={e=>updatePreset(e.target.value as ArrangementOptions['preset'])}>
            {presets.map(p=><option key={p.id} value={p.id}>{cast && p.id === 'solo-satb' ? '主唱与合唱' : p.label}</option>)}
          </FieldSelect>
        </div>
        {soloChoir && <ChoirSetup profile={profile} onChange={changeProfile} disabled={locked}/>}
        {soloChoir && <ChoirRanges profile={profile} disabled={locked} onChange={changeProfile} onListen={midi => {
          stopPreview.current?.();
          return (previewEngine.current ??= new PlaybackEngine()).referencePitch(midi);
        }}/>}
        {soloChoir && analysis && recommendation && <section className="choir-advice" aria-live="polite">
          <div><strong>{followRecommendation ? '推荐' : previous ? '当前设置' : '自选'} · {arrangementMethods[engine]}</strong>
            {!followRecommendation && <button className="text-button" onClick={()=>useSuggested(recommendation)}>采用推荐方式</button>}</div>
          <p>{!followRecommendation ? explainDraft(options, analysis)
            : cast && sameChoir(profile, cast.profile) ? cast.reason
            : cast?.rhythm && sameChoir(profile, cast.rhythm) ? '男高接弱拍，男中音留在正拍，VP 接鼓点。'
            : explainDraft(options, analysis)}</p>
          {cast && !locked && <div className="choir-rosters">
            {!sameChoir(profile,cast.profile) && <button className="text-button" type="button" onClick={()=>useChoir(cast.profile)}>
              按这首歌推荐（{choirSize(cast.profile)} 人{cast.rhythm ? ' · T1/T2' : ''}）
            </button>}
            {cast.rhythm && !sameChoir(profile,cast.rhythm) && <button className="text-button" type="button" onClick={()=>useChoir(cast.rhythm!)}>
              {sameChoir(profile,cast.profile) ? 'T2 改唱 VP' : '男中音和 VP'}（{choirSize(cast.rhythm)} 人）
            </button>}
            {lastChoir && !sameChoir(profile,lastChoir) && !sameChoir(lastChoir,cast.profile) &&
             !(cast.rhythm && sameChoir(lastChoir,cast.rhythm)) &&
              <button className="text-button" type="button" onClick={()=>useChoir(lastChoir)}>用上次的编制（{choirSize(lastChoir)} 人）</button>}
          </div>}
          {!!missedVocalCheck && <p role="status">这份底稿未完成叠唱核对。请先试听主旋律，或重新导入录音。</p>}
          {expanded && <div><span>录音中有 {duets} 处可能的叠唱。</span>
            <button type="button" className="text-button" onClick={()=>changeProfile(expanded)}>
              试用双主唱和分部（{choirSize(expanded)} 人）
            </button></div>}
          {profile.Solo === 2 && !(cast && followRecommendation && sameChoir(profile,cast.profile)) && <p>{duets
            ? '两位主唱按句接唱，能听出独立声线且音域合适时叠唱。'
            : 'Solo A、B 在换气处接唱同一条主旋律。没有合适的交接处时保留独唱。'}</p>}
          {!!profile.VP && !drums.length && <p>{options.percussion && options.vocalWriting
            ? '没有鼓轨，按人声重音和低音写一条 VP 建议。' : '没有可用鼓轨，本次不另写 VP。'}</p>}
          {analysis.layered && !options.vocalSplit && <p>{options.upperMelody ? '主唱取高声线，原谱保留其他叠唱。' : '主旋律含叠唱，请先试听。'}</p>}
          {(['S','A','T','B'] as const).some(v=>profile[v]>1) &&
            <p>{options.divisi?.length
              ? options.sectionUnison === false
                ? `${options.divisi.join('、')} 分部演唱，保留各自的休止。`
                : pairedStrums(options)
                  ? '同部一起唱扫弦，遇到独立答句再分开。'
                : options.vocalWriting === 'ensemble-2'
                  ? `${options.divisi.join('、')} 分部演唱，主唱整小节休止时可同部齐唱。`
                  : `${options.divisi.join('、')} 适合时分成两线，其余团员齐唱。`
              : '同声部团员齐唱。'}</p>}
          {cuts.length > 0 && <div role="radiogroup" aria-label="编配长度">
            {countOnly && <label className="choir-form"><input type="radio" name="length" checked={keepIntro}
              onChange={()=>chooseLength('count')}/>保留 {repeatBars * 2} 小节前奏，跳过开头空拍</label>}
            <label className="choir-form"><input type="radio" name="length" checked={compact && !keepIntro}
              onChange={()=>chooseLength('compact')}/>{cuts.join('，')}</label>
            <label className="choir-form"><input type="radio" name="length" checked={!compact}
              onChange={()=>chooseLength('full')}/>{narration ? (opening?.empty ? '保留原始开头（含空拍）' : '保留原始前奏与间奏')
                : `保留全曲（${project.measures} 小节${countOnly ? '，含空拍' : ''}）`}</label>
          </div>}
          {narration && <label className="choir-form">
            <SettingSwitch checked={!!options.omitNarrationAfter}
              onChange={checked => setOptions({ ...options, omitNarrationAfter: checked ? narration : undefined })} />
            略去片尾旁白
          </label>}
        </section>}
        {leadChoices.length > 0 ? (
          <div className="arrange-lead-controls">
            <label className="field-label">
              主旋律来自
              <FieldSelect
                value={lead?.id ?? ''}
                disabled={locked}
                aria-describedby={locked ? lockHelpId : undefined}
                onChange={(event) => updateLead(event.target.value)}
              >
                {!lead && <option value="" disabled>请选择主旋律</option>}
                {likelyLeads.map((part) => (
                  <option key={part.id} value={part.id}>
                  {part.name}{part.id === recommended?.id ? project.source.kind==='audio' && part.roleSource!=='manual' ? '（候选，归属未核准）' : '（推荐）' : ''}
                  </option>
                ))}
                {leadChoices.length > likelyLeads.length && <optgroup label="其他声部">
                  {leadChoices.filter(p=>!likelyLeads.includes(p)).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>}
              </FieldSelect>
            </label>
            <button type="button" className="secondary-button" disabled={!previewAvailable} onClick={() => void togglePreview()}>
              {previewing==='solo' ? <Stop size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
              {previewing==='solo' ? '停止试听' : '试听主旋律'}
            </button>
          </div>
        ) : (
          <p className="workflow-status" role="status">
            原曲需要至少一个可选的有音高声部，才能生成合唱谱。
          </p>
        )}
        {project.source.kind === 'audio' && lead?.id === 'game-vocals' && options.preset === 'solo-satb' &&
          profile.Solo === 1 && project.source.analysis?.groupResponses?.length === 1 && !ownership?.intervals.length && (
          <section className="choir-confirm"><label><input type="checkbox" disabled={locked}
            checked={!!options.assignGroupResponse} onChange={e=>{ stopPreview.current?.();
              setOptions({...options,assignGroupResponse:e.target.checked}); }}/>
            群唱接句 · 实验</label>
            <p>检测到一段独立群唱。按音域和换气分给和声歌手，调整相应段落的自动伴奏。无法完整接唱时保留 Solo。</p></section>
        )}
        {ownership?.choiceError && <p role="alert">{ownership.choiceError}</p>}
        {ownership && (ownership.intervals.length>0 || ownership.branchPhrases.length>0) && <section className="choir-confirm" aria-label="主唱归属处理">
          <strong>哪些音交给主唱唱？</strong>
          {!!ownership.heldTrackCount && <p>这版自动主线已整轨停用；不会用伴唱顶替。可在「主旋律疑句」恢复，或明确选用另一声部。</p>}
          {ownership.branchPhrases.map(p=><p key={`${p.firstBar}-${p.lastBar}`}>第 {p.firstBar}–{p.lastBar} 小节：听者已选{reviewBranchNames[p.branch]}的 {p.notes} 个音。锁定段落仍用已接受的版本。</p>)}
          <p>原谱保留全部识别音。{ownership.listenerRejectedCount > 0 && `听者已否决 ${ownership.listenerRejectedCount} 个音的主唱归属；这些音不进入新 Solo。`}
            {ownership.reviewOnlyCount > 0 && `另有 ${ownership.reviewOnlyCount} 个识别音尚待核对，默认不分配；不是认定原唱休止。`}</p>
          {ownership.intervals.some(i => i.reason === 'separator-disagreement') && <p>有些发音的主伴归属在两套分离器里正好相反。可在「主旋律疑句」分别听录音与唱谱，再选择要跟的线。</p>}
          {ownership.reviewOnlyCount > 0 && <label><input type="checkbox" disabled={locked} checked={options.leadOwnershipPolicy==='include-unverified'}
            onChange={e=>{stopPreview.current?.(); setOptions({...options,leadOwnershipPolicy:e.target.checked?'include-unverified':undefined});}}/>仅本次也试唱待核对的音（不含听者已否决的音）</label>}
          {!previewAvailable && <p role="status">{noEligibleLeadMessage}</p>}
        </section>}
        {previewError && <p className="workflow-status arrange-preview-error" role="alert">{previewError}</p>}
        {confirmMaterial && <div className="choir-confirm">
          <button className="secondary-button" onClick={()=>void togglePreview(true)}>{previewing==='band'?'停止试听':'试听原谱合奏'}</button>
          <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
            {options.vocalWriting === 'ensemble-2'
              ? '按录音底稿试编，主旋律、节拍和和声仍待听校'
              : '我已核对主旋律、节拍和和声依据'}</label>
        </div>}
        <details className="workflow-details">
          <summary>{sourceChant ? '伴奏与编配设置' : '编配设置'}</summary>
        {soloChoir && lead && (
          <div className="arrange-method">
            <label className="field-label">
              编配方式
              <FieldSelect
                value={engine}
                aria-describedby={methodHelpId}
                onChange={event => updateMethod(event.target.value as ArrangementEngine)}
              >
                {Object.entries(arrangementMethods).filter(([id]) => id !== 'written-choir' || (written && !locked)).map(([id, label]) => (
                  <option key={id} value={id} disabled={!chantOptions.length && isSourceChant(id as ArrangementEngine)}>
                    {label}{id === (recommendation?.engine ?? 'v2') ? '（推荐）' : ''}
                  </option>
                ))}
              </FieldSelect>
            </label>
            <div id={methodHelpId} className="arrange-method-help">
              <p className="workflow-status">{methodDescription[engine]}</p>
              {sourceChant && bass && <p className="workflow-status">{selectedSources.length === 1
                ? `和声与低音取自 ${sourceName(bass)}。`
                : `和声取自 ${selectedSources.map(sourceName).join('、')}，低音取自 ${sourceName(bass)}。`}</p>}
              {sourceChant && bass && options.sourceInterludes === 'compact' && (
                <p className="workflow-status">能保留主唱再入提示的长间奏会缩成可唱过渡。</p>
              )}
            </div>
          </div>
        )}
          <div className="arrange-fields">
            {(!soloChoir || engine === 'groove') && <label>
              编配风格
              <FieldSelect
                value={options.style}
                onChange={(event) =>
                  customizeMethod({ style: event.target.value as ArrangementOptions['style'] })
                }
              >
                <option value="pop">流行 · 律动衬底</option>
                <option value="choral">合唱 · 连贯长音</option>
                <option value="jazz">爵士 · 延伸和声</option>
              </FieldSelect>
            </label>}
            {(!soloChoir || engine === 'groove' || engine === 'jazz-ballad' || options.vpSourceId) && <label>
              歌者难度
              <FieldSelect
                value={options.difficulty}
                onChange={(event) =>
                  customizeMethod({
                    difficulty: event.target.value as ArrangementOptions['difficulty'],
                  })
                }
              >
                <option value="easy">入门 · 简化节奏</option>
                <option value="medium">常规 · 平衡表现力</option>
                <option value="advanced">进阶 · 更丰富的织体</option>
              </FieldSelect>
            </label>}
            <label>
              整体移调
              <FieldSelect
                value={options.transpose}
                disabled={locked}
                aria-describedby={locked ? lockHelpId : undefined}
                onChange={(event) => customizeMethod({ transpose: Number(event.target.value) })}
              >
                {Array.from({ length: 25 }, (_, i) => i - 12)
                  .concat(Math.abs(options.transpose) > 12 ? [options.transpose] : [])
                  .sort((a, b) => a - b)
                  .map((value) => (
                    <option key={value} value={value}>
                      {value === 0 ? '原调' : `${value > 0 ? '+' : ''}${value} 半音`}
                    </option>
                  ))}
              </FieldSelect>
            </label>
          </div>
          {soloChoir && (sourceChant || engine !== 'v2' || options.formPlan) && (
            <div className="arrange-method-settings">
              {options.engine === 'jazz-ballad' && (analysis?.compingPart || options.balladPhrasing==='comping' || options.balladPhrasing==='phrase-groups' || (project.timeSignature[0]===4 && project.timeSignature[1]===4)) ? (
                <label className="field-label">
                  伴唱节奏
                  <FieldSelect value={options.balladPhrasing ?? 'classic'}
                    onChange={event=>customizeMethod({balladPhrasing:event.target.value==='classic'?undefined:event.target.value as ArrangementOptions['balladPhrasing']})}>
                    <option value="vocal-layers">错拍低音与分层和声</option>
                    <option value="phrase-groups">按乐句分组伴唱（试听）</option>
                    <option value="comping" disabled={!analysis?.compingPart}>弱拍和弦与接唱</option>
                    <option value="source-phrases">随伴奏分句</option>
                    <option value="classic">基础节奏</option>
                  </FieldSelect>
                </label>
              ) : (options.engine === 'jazz-ballad' || options.engine === 'lyrical') && (
                <label className="chant-source">
                  <SettingSwitch
                    checked={options.balladPhrasing === 'source-phrases'}
                    onChange={checked =>
                      customizeMethod({
                        balladPhrasing: checked ? 'source-phrases' : undefined,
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
                  <strong>和声与织体</strong>
                  {!project.chords.length && project.source.kind !== 'audio' && (
                    <label className="chant-bass">
                      和声来源
                      <FieldSelect aria-label="律动和声来源" value={options.grooveHarmony ?? ''}
                        onChange={e => customizeMethod({
                          grooveHarmony: (e.target.value || undefined) as ArrangementOptions['grooveHarmony'],
                          ...(e.target.value === 'source-plan' ? {} : { harmonyColours: undefined }),
                        })}>
                        <option value="">整小节推断</option>
                        <option value="written-blocks">键盘与低音确认小节内换和弦（实验）</option>
                        <option value="source-plan">原谱伴奏逐拍和声（实验）</option>
                      </FieldSelect>
                    </label>
                  )}
                  {options.grooveHarmony === 'source-plan' && (
                    <label className="chant-bass">
                      伴奏色彩音
                      <FieldSelect aria-label="伴奏色彩音" value={options.harmonyColours ?? ''}
                        onChange={e => customizeMethod({ harmonyColours: (e.target.value || undefined) as ArrangementOptions['harmonyColours'] })}>
                        <option value="">不加</option>
                        <option value="printed">内声部唱出九音、六音（实验）</option>
                        <option value="open">唱出，但不加与三音成半音的九音（实验）</option>
                      </FieldSelect>
                    </label>
                  )}
                  <strong>律动与曲式</strong>
                  <label className="chant-source">
                    <SettingSwitch
                      checked={!!options.groovePhrasing}
                      onChange={checked =>
                        customizeMethod({ groovePhrasing: checked ? 'pulse' : undefined })
                      }
                    />
                    女高与低音随乐句变化
                  </label>
                  <label className="chant-source">
                    <SettingSwitch
                      checked={options.sopranoEnsemble === 'choir'}
                      onChange={checked =>
                        customizeMethod({
                          sopranoEnsemble: checked ? 'choir' : 'plain',
                        })
                      }
                    />
                    女高随合唱入拍
                  </label>
                  <label className="chant-source">
                    <SettingSwitch
                      checked={options.harmonyTexture === 'colored'}
                      onChange={checked =>
                        customizeMethod({
                          harmonyTexture: checked ? 'colored' : 'static',
                        })
                      }
                    />
                    内声部随和弦换字
                  </label>
                  <label className="chant-source">
                    <SettingSwitch
                      checked={options.bassContinuity === 'chord'}
                      onChange={checked =>
                        customizeMethod({
                          bassContinuity: checked ? 'chord' : 'source',
                        })
                      }
                    />
                    低音补满和弦空档
                  </label>
                  {grooveBass && <label className="chant-source">
                    <SettingSwitch checked={options.bassDevelopment === 'phrase'}
                      onChange={checked => customizeMethod({ bassDevelopment: checked ? 'phrase' : undefined })} />
                    保留前奏，重复低音随乐句变化
                  </label>}
                  {!options.omitNarrationAfter && <label className="chant-bass">
                    编配结束小节
                    <input type="number" min={1} max={project.measures} placeholder={`全曲（${project.measures}）`}
                      value={options.grooveEndBar ?? ''}
                      onChange={e => customizeMethod({ grooveEndBar: e.target.value ? Number(e.target.value) : undefined })} />
                  </label>}
                  <label className="chant-bass">
                    低音取自
                    <FieldSelect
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
                    </FieldSelect>
                  </label>
                  {grooveParts.some(
                    (part) => part.role === 'instrument' && part.id !== options.bassPartId,
                  ) && <details className="arrange-hooks"><summary>指定器乐动机来源</summary>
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
                  </details>}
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
                      <FieldSelect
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
                      </FieldSelect>
                    </label>
                  )}
                  <label className="chant-bass">
                    内部间奏
                    <FieldSelect
                      value={options.sourceInterludes ?? 'preserve'}
                      onChange={event => customizeMethod({
                        sourceInterludes: event.target.value as ArrangementOptions['sourceInterludes'],
                      })}
                    >
                      <option value="compact">紧凑 · 可唱过渡</option>
                      <option value="preserve">保留原谱长度</option>
                    </FieldSelect>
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
                    disabled={profile[voice]<2}
                    onChange={(event) => {
                      const selected = new Set(options.divisi ?? []);
                      if (event.target.checked) selected.add(voice);
                      else selected.delete(voice);
                      customizeMethod({
                        divisi: (['S', 'A', 'T', 'B'] as const).filter((item) => selected.has(item)),
                        vocalSplit: selected.has('S') ? options.vocalSplit : undefined,
                        sopranoRelay: selected.has('S') ? options.sopranoRelay : undefined,
                      });
                    }}
                  />
                  {voice}2
                </label>
              ))}
              {!!options.divisi?.length && <label title="只跟唱同声部的完整空小节，保留弱起、长音和独立分句。领唱和 VP 不参与。">
                <SettingSwitch checked={options.sectionUnison !== false}
                  onChange={checked => customizeMethod({ sectionUnison: checked })} />
                {pairedStrums(options) ? '同部齐唱扫弦与间奏'
                  : options.vocalWriting === 'ensemble-2' ? '主唱休止整小节时同部齐唱' : '整小节休止时同部齐唱'}
              </label>}
              {options.engine === 'groove' && options.divisi?.includes('S') && (
                <label>
                  <SettingSwitch checked={options.vocalSplit === 'upper'}
                    onChange={checked => customizeMethod({ vocalSplit: checked ? 'upper' : undefined })} />
                  Solo 唱上声线，S2 与合唱接叠唱
                </label>
              )}
              {options.engine === 'groove' && options.divisi?.includes('S') && (
                <label>
                  <SettingSwitch checked={!!options.sopranoRelay}
                    onChange={checked => customizeMethod({ sopranoRelay: checked || undefined })} />
                  S2 接唱伴奏动机
                </label>
              )}
            </fieldset>
          )}
          {!soloChoir && <label className="toggle-row">
            <div>
              <MusicNotes size={22} />
              <div>
                <strong>加入人声打击乐</strong>
                <p>B / pf / ts 拟声音节，与主声部分开排练</p>
              </div>
            </div>
            <SettingSwitch
              disabled={locked}
              checked={options.percussion}
              onChange={checked => setOptions({ ...options, percussion:checked })}
            />

          </label>}
          {soloChoir && options.vpSourceId && drums.length > 1 && (
            <label className="chant-bass">
              鼓点来源
              <FieldSelect
                value={options.vpSourceId}
                  onChange={(event) => customizeMethod({ vpSourceId: event.target.value })}
              >
                {drums.map((part) => (
                  <option key={part.id} value={part.id}>
                    {part.name}
                  </option>
                ))}
              </FieldSelect>
            </label>
          )}
        </details>
        {chantBlocked && (
          <p className="workflow-status" role="status">
            请在伴奏设置中选择至少一个声部，或改用合唱配和声。
          </p>
        )}
        </>}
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
        {generationError && <p role="alert" className="workflow-status arrange-preview-error">{generationError}</p>}
        <div className="modal-actions arrange-actions">
          <button className="secondary-button" onClick={close}>
            返回总谱
          </button>
          {sourceChant && current && (
            <button
              className="secondary-button"
              disabled={blocked}
              onClick={() => generate(true)}
            >
              <Sparkle size={17} /> 生成变体
            </button>
          )}
          <button className="primary-button" disabled={blocked} onClick={() => generate()}>
            {busy ? '正在编配…' : current?.arrangement || initialOptions ? '重新生成编配' : '生成阿卡贝拉谱'}{' '}
            <ArrowRight size={18} />
          </button>
        </div>
      </div>
    </Modal>
  );
}
