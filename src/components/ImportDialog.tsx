import { SettingSwitch } from './rehearsal/SquishSwitch';
import { FieldSelect } from './rehearsal/GlideSelect';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  FileAudio,
  FileText,
  Headphones,
  LockKey,
  UploadSimple,
  WarningCircle,
  Waveform,
} from '@phosphor-icons/react';
import Modal from './Modal';
import { JobStateLine } from './rehearsal/flow/JobStateLine';
import {
  analyzeAudio,
  cancelJob,
  getHealth,
  getJob,
  recognizeScore,
  getOmrJob,
  cancelOmrJob,
  type AudioAnalysisMode,
  type EngineHealth,
  type OmrEngine,
} from '../lib/api';
import { importScoreFile, omrHasWrittenTempo, projectFromOmr } from '../lib/import';
import type { AnalysisJob, OmrJob, ScoreProject } from '../lib/types';
import { importProjectBundle } from '../lib/projectBundle';
import { findConfirmedArrangement, openConfirmedArrangement, type ConfirmedArrangement } from '../lib/confirmedArrangement';
import type { WorkspaceState } from '../lib/storage';
import './workflows.css';

interface Props {
  onClose: () => void;
  onImport: (project: ScoreProject) => Promise<boolean>;
  onAudioResult?: (project: ScoreProject) => Promise<boolean>;
  onDemo: () => void;
  onWorkspace: (workspace: WorkspaceState) => Promise<boolean>;
}
type VocalDecoder = 'standard' | 'legato' | 'acoustic' | 'rosvot' | 'phoneme' | 'game';

export const PENDING_ANALYSIS_KEY = 'coro.pending-analysis.v1';
/** Mirrors server/omr.py MAX_PAGES. */
export const OMR_MAX_PAGES = 30;

const stageLabels: Record<string, string> = {
  queued: '等待分析',
  decoding: '读取音频',
  rhythm: '分析节拍',
  instruments: '判断音色候选',
  separating: '分离音轨',
  transcribing: '逐轨转谱',
  'voice-verification': '核对主唱音高',
  'separator-crosscheck': '交叉核对声部分配',
  'solo-identity-routing': '核对新 Solo 中未分配的发音',
  harmony: '从伴奏辨识和弦',
  'vocal-notes': '重建主唱词音节奏',
  multi: '联合识别伴奏声部',
  game: 'GAME Medium 人声转谱',
  lyrics: '对齐歌词',
  score: '生成总谱',
  complete: '转谱完成',
};

export default function ImportDialog({ onClose, onImport, onAudioResult, onDemo, onWorkspace }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const parsedFile = useRef<{ workspace: WorkspaceState } | { project: ScoreProject } | undefined>(undefined);
  const [file, setFile] = useState<File>();
  const [lookup, setLookup] = useState<{ file: File; match?: ConfirmedArrangement; error?: string }>();
  const [transcribeAgain, setTranscribeAgain] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedMode, setMode] = useState<AudioAnalysisMode>();
  const [quality, setQuality] = useState<'auto' | 'raw'>('auto');
  const [chosenDecoder, setChosenDecoder] = useState<VocalDecoder>();
  const [verification, setVerification] = useState<'full' | 'sampled'>('full');
  const [vocalCrosscheck,setVocalCrosscheck] = useState(false);
  const [branchScores,setBranchScores] = useState(false);
  const [tempo, setTempo] = useState('');
  const [lyricsLrc, setLyricsLrc] = useState('');
  const [maxSeconds, setMaxSeconds] = useState(600);
  const [health, setHealth] = useState<EngineHealth>();
  const [healthError, setHealthError] = useState(false);
  const [job, setJob] = useState<AnalysisJob | OmrJob>();
  const [firstPage, setFirstPage] = useState(1);
  const [lastPage, setLastPage] = useState('');
  const [readText, setReadText] = useState(false);
  const [omrEngine, setOmrEngine] = useState<OmrEngine>('auto');
  const [textLayer, setTextLayer] = useState(true);
  const [completedJob, setCompletedJob] = useState<AnalysisJob | OmrJob>();
  const [needsTempo, setNeedsTempo] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [canDismiss, setCanDismiss] = useState(false);
  const [tempoChoice, setTempoChoice] = useState('');
  const jobKind = useRef<'audio' | 'omr'>('audio');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const activeJob = useRef<string | undefined>(undefined);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const openingResult = useRef(false);
  const stoppingJob = useRef(false);
  const pendingKey = (id: string) => `${jobKind.current === 'omr' ? 'omr:' : ''}${id}`;
  const forgetPending = (id: string) => {
    try {
      if (localStorage.getItem(PENDING_ANALYSIS_KEY) === pendingKey(id)) {
        localStorage.removeItem(PENDING_ANALYSIS_KEY);
      }
    } catch {
      // A denied storage operation must not interrupt importing a result.
    }
  };
  const scoreFile = Boolean(file && /\.(musicxml|xml|mxl|mid|midi|json|coro)$/i.test(file.name));
  const imageScore = Boolean(file && /\.(pdf|png|jpe?g|tiff?|webp|bmp)$/i.test(file.name));
  const recording = !scoreFile && !imageScore ? file : undefined;
  const checking = !!recording && lookup?.file !== recording;
  const match = recording && lookup?.file === recording ? lookup.match : undefined;
  const confirmed = transcribeAgain ? undefined : match;
  const directImport = scoreFile || !!confirmed;
  useEffect(() => {
    if (!recording) return;
    const ctrl = new AbortController();
    const timeout = window.setTimeout(() => {
      ctrl.abort();
      setLookup({ file: recording, error: '核对确认版超时。可以重新选择文件或直接转谱。' });
    }, 7500);
    void findConfirmedArrangement(recording, ctrl.signal).then(
      match => { if (!ctrl.signal.aborted) setLookup({ file: recording, match }); },
      () => { if (!ctrl.signal.aborted) setLookup({ file: recording, error: '未能核对本机确认版。可以重新选择文件或直接转谱。' }); },
    ).finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      ctrl.abort();
    };
  }, [recording]);
  const ready = (key: string) => {
    const engine = health?.engines[key];
    return typeof engine === 'boolean' ? engine : (engine?.ready ?? engine?.available ?? false);
  };
  const omrReady = (name: 'homr' | 'audiveris') => {
    const engine = health?.engines.omr;
    if (!engine || typeof engine === 'boolean') return false;
    const engines = engine.engines as Record<string, { ready?: boolean }> | undefined;
    // Older backends report only Audiveris without a per-engine table.
    return engines ? Boolean(engines[name]?.ready) : name === 'audiveris' && Boolean(engine.ready);
  };
  const homrReady = omrReady('homr');
  const audiverisReady = omrReady('audiveris');
  const activeOmrEngine = omrEngine === 'auto'
    ? (homrReady ? 'homr' : audiverisReady ? 'audiveris' : undefined)
    : omrEngine;
  const phonemeReady = ready('phonemeNotes') && ready('quality');
  const rosvotReady = ready('vocalNotes') && ready('quality');
  const gameReady = ready('game') && ready('demucs') && ready('quality');
  // Only a legacy server without the draft route starts in the general score mode.
  // Missing model files must not silently change a requested analysis.
  const legacyServer = !!health && !('arrangementDraft' in health.engines);
  const mode = selectedMode ?? (legacyServer ? 'multi' : 'arrangement');
  const isArrangementDraft = mode === 'arrangement';
  const decoder = mode === 'multi' || isArrangementDraft ? 'game' : (chosenDecoder ?? 'game');
  const requestQuality = isArrangementDraft ? 'auto' : quality;
  const separateAuto = mode === 'separate' && requestQuality === 'auto';
  const requestDecoder = requestQuality === 'auto' && mode !== 'quick' ? decoder : 'standard';
  const sourceReady =
    ready('ffmpeg') &&
    (isArrangementDraft
      ? ready('arrangementDraft')
      : mode === 'multi' ? ready('yourMT3') : ready('basicPitch') && (mode !== 'separate' || ready('demucs'))) &&
    (requestDecoder !== 'game' || gameReady) &&
    (requestDecoder !== 'phoneme' || phonemeReady) &&
    (requestDecoder !== 'rosvot' || rosvotReady);

  const chooseMode = (next: AudioAnalysisMode) => {
    if (next === mode) return;
    setMode(next);
    // Switching between full-length analyses must keep a deliberately selected excerpt.
    if (next !== 'multi' && next !== 'arrangement') setMaxSeconds((value) => Math.min(value, 300));
    else if (mode !== 'multi' && !isArrangementDraft) setMaxSeconds(600);
  };

  const checkHealth = () => {
    setHealthError(false);
    setHealth(undefined);
    void getHealth()
      .then((result) => {
        if (mounted.current) setHealth(result);
      })
      .catch(() => {
        if (mounted.current) setHealthError(true);
      });
  };
  useEffect(() => {
    mounted.current = true;
    checkHealth();
    let pending: string | null = null;
    try {
      pending = localStorage.getItem(PENDING_ANALYSIS_KEY);
    } catch {
      // Direct import remains usable with storage unavailable.
    }
    if (pending && /^(?:omr:)?[a-f0-9]{32}$/.test(pending)) {
      jobKind.current = pending.startsWith('omr:') ? 'omr' : 'audio';
      const id = pending.replace(/^omr:/, '');
      activeJob.current = id;
      setBusy(true);
      setCanDismiss(true);
      setJob({
        id,
        status: 'queued',
        progress: 0,
        stage: '恢复任务',
        message: '正在读取本地引擎中尚未接收的分析结果。',
      });
      void poll(id);
    }
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);
  const choose = (selected?: File) => {
    if (!selected) return;
    setError('');
    setFile(undefined);
    if (file !== selected) setLookup(undefined);
    setTranscribeAgain(false);
    parsedFile.current = undefined;
    const fileLimit = /\.coro$/i.test(selected.name)
      ? 300
      : /\.(pdf|png|jpe?g|tiff?|webp|bmp)$/i.test(selected.name)
        ? 50
        : 100;
    if (selected.size > fileLimit * 1024 * 1024) {
      setError(`文件超过 ${fileLimit} MB。请裁剪或压缩后再导入。`);
      return;
    }
    if (
      !/\.(wav|mp3|flac|m4a|ogg|opus|aac|aiff?|mp4|musicxml|xml|mxl|mid|midi|json|coro|pdf|png|jpe?g|tiff?|webp|bmp)$/i.test(
        selected.name,
      )
    ) {
      setError('不支持此文件类型。支持音频、PDF/图片谱、MIDI、MusicXML 与 Coro 工程。');
      return;
    }
    setFile(selected);
    setFirstPage(1);
    setLastPage('');
    setJob(undefined);
    setCompletedJob(undefined);
    setOpenFailed(false);
    setNeedsTempo(false);
  };
  const openResult = async (result: AnalysisJob | OmrJob, bpm?: number) => {
    if (openingResult.current) return;
    openingResult.current = true;
    setOpening(true);
    setOpenFailed(false);
    setError('');
    try {
      const project =
        'musicxml' in result && result.musicxml
          ? projectFromOmr(result, bpm)
          : 'project' in result && result.project
            ? result.project
            : undefined;
      if (!project) throw new Error('任务未返回可读取的乐谱。');
      const open = jobKind.current === 'audio' && onAudioResult ? onAudioResult : onImport;
      if (await open(project)) forgetPending(result.id);
      else {
        setOpenFailed(true);
        setError('当前工程未能切换。识别结果已保留，可以重试打开。');
      }
    } catch (cause) {
      setOpenFailed(true);
      setError(cause instanceof Error ? cause.message : '打开识别结果失败。');
    } finally {
      openingResult.current = false;
      if (mounted.current) setOpening(false);
    }
  };
  const handleJob = async (current: AnalysisJob | OmrJob) => {
    setJob(current);
    setError('');
    if (current.status === 'complete') {
      activeJob.current = undefined;
      setBusy(false);
      if (!(('musicxml' in current && current.musicxml) || ('project' in current && current.project))) {
        forgetPending(current.id);
        setError('任务未返回可读取的乐谱。请重新识别。');
        return;
      }
      setCompletedJob(current);
      if ('musicxml' in current && current.musicxml && !omrHasWrittenTempo(current)) {
        setTempoChoice('');
        setNeedsTempo(true);
      } else await openResult(current);
    } else if (current.status === 'error' || current.status === 'cancelled') {
      forgetPending(current.id);
      activeJob.current = undefined;
      setBusy(false);
      if (current.status === 'error') setError(current.error ?? current.message ?? '分析已停止。');
    } else pollTimer.current = setTimeout(() => void poll(current.id), 1300);
  };
  const poll = async (id: string) => {
    try {
      const current = jobKind.current === 'omr' ? await getOmrJob(id) : await getJob(id);
      if (!mounted.current || activeJob.current !== id || stoppingJob.current) return;
      await handleJob(current);
    } catch (cause) {
      if (!mounted.current || activeJob.current !== id || stoppingJob.current) return;
      const message = cause instanceof Error ? cause.message : '读取分析进度失败。';
      if (/找不到.*任务|404|Not Found/i.test(message)) {
        forgetPending(id);
        activeJob.current = undefined;
        setBusy(false);
        setJob(undefined);
        setError('本地引擎找不到上次任务。请重新选择文件。');
        return;
      }
      setError(`暂时无法读取进度，正在重试。 ${message}`);
      pollTimer.current = setTimeout(() => void poll(id), 3500);
    }
  };
  const confirmTempo = async (useDefault = false) => {
    if (!completedJob) return;
    const value = Number(tempoChoice);
    if (!useDefault && (!Number.isFinite(value) || value < 10 || value > 500)) {
      setError('请填写 10–500 之间的速度，或选择稍后再改。');
      return;
    }
    await openResult(completedJob, useDefault ? undefined : value);
  };
  const begin = async () => {
    if (!file || busy || completedJob || checking) return;
    setError('');
    setJob(undefined);
    setCanDismiss(false);
    setBusy(true);
    try {
      if (directImport) {
        const parsed =
          parsedFile.current ??
          (confirmed
            ? { workspace: await openConfirmedArrangement(confirmed, AbortSignal.timeout(30_000)) }
            : /\.coro$/i.test(file.name)
            ? { workspace: await importProjectBundle(file) }
            : { project: await importScoreFile(file) });
        if (!mounted.current) return;
        parsedFile.current = parsed;
        const imported =
          'workspace' in parsed ? await onWorkspace(parsed.workspace) : await onImport(parsed.project);
        if (!imported) setError('当前工程未能切换。处理好本机保存问题后，可用同一个文件重试。');
        if (mounted.current) setBusy(false);
        return;
      }
      if (
        !imageScore &&
        tempo &&
        (!Number.isFinite(Number(tempo)) || Number(tempo) < 30 || Number(tempo) > 240)
      )
        throw new Error('速度提示需在 30 至 240 BPM 之间。');
      jobKind.current = imageScore ? 'omr' : 'audio';
      if (
        imageScore &&
        (!Number.isInteger(firstPage) ||
          firstPage < 1 ||
          firstPage > 200 ||
          (lastPage &&
            (!Number.isInteger(Number(lastPage)) ||
              Number(lastPage) > 200 ||
              Number(lastPage) < firstPage ||
              Number(lastPage) - firstPage + 1 > OMR_MAX_PAGES)))
      )
        throw new Error(`请选择有效页码，每次最多识别 ${OMR_MAX_PAGES} 页。`);
      const created = imageScore
        ? await recognizeScore(file, {
            firstPage,
            lastPage: lastPage ? Number(lastPage) : undefined,
            readText: activeOmrEngine === 'audiveris' && readText,
            engine: omrEngine,
            textLayer: activeOmrEngine === 'homr' && textLayer,
          })
        : await analyzeAudio(file, {
            mode,
            tempo: tempo ? Number(tempo) : undefined,
            maxSeconds,
            quality: requestQuality,
            decoder: requestDecoder,
            lyricsLrc: requestDecoder === 'game' ? lyricsLrc : undefined,
            verification: separateAuto ? verification : 'full',
            vocalCrosscheck: mode==='multi' && requestDecoder==='game' && ready('separatorCrosscheck') && vocalCrosscheck,
            branchScores: mode==='multi' && requestDecoder==='game' && branchScores,
          });
      activeJob.current = created.id;
      try {
        localStorage.setItem(PENDING_ANALYSIS_KEY, pendingKey(created.id));
        setCanDismiss(true);
      } catch {
        setCanDismiss(false);
      }
      setJob(created);
      void poll(created.id);
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : '导入失败，请重试。');
    }
  };
  const stop = async () => {
    const id = activeJob.current;
    if (!id || stoppingJob.current) return;
    stoppingJob.current = true;
    setStopping(true);
    clearTimeout(pollTimer.current);
    try {
      const result = jobKind.current === 'omr' ? await cancelOmrJob(id) : await cancelJob(id);
      await handleJob(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '取消失败，正在重新读取任务进度。');
      pollTimer.current = setTimeout(() => void poll(id), 1300);
    } finally {
      stoppingJob.current = false;
      setStopping(false);
    }
  };
  const close = () => {
    if (opening || stopping || ((busy || completedJob) && !canDismiss)) return;
    onClose();
  };
  const discardResult = () => {
    if (!completedJob) return;
    forgetPending(completedJob.id);
    setCompletedJob(undefined);
    setOpenFailed(false);
    setNeedsTempo(false);
    setJob(undefined);
    setError('');
  };
  const processing = busy || opening || stopping;
  const omr = job ? jobKind.current === 'omr' : imageScore;
  const recognition = omr ? '识别谱页' : '音频转谱';
  const recovering = job?.stage === '恢复任务';
  const jobState = completedJob ? 'done' : job?.status === 'cancelled' ? 'cancelled'
    : job?.status === 'error' || job?.status === 'complete' ? 'failed'
    : !job || recovering || job.status === 'queued' ? 'pending' : 'running';
  const percent = jobState === 'running' && Number.isFinite(job?.progress) ? Math.max(0, Math.min(100, Math.round(job!.progress))) : undefined;
  const omrStages: Record<string, string> = { preparing: '准备谱页', resampling: '调整谱页分辨率', recognizing: '识别谱页', transcribing: '识别谱页', 'reading-text': '读取歌词与和弦', merging: '合并谱页', routing: '整理声部' };
  const phase = !job ? '正在提交文件…' : recovering ? '正在核实上次任务…' : jobState === 'done' ? '结果已就绪'
    : jobState === 'failed' ? '未取得可用结果' : jobState === 'cancelled' ? '已取消' : (omr ? omrStages[job.stage] : undefined) ?? stageLabels[job.stage] ?? job.stage;
  const showFile = !processing && !completedJob;
  const showAudioOptions = showFile && recording && !checking && !confirmed;
  const audioSummary = { arrangement: '阿卡贝拉编配底稿', multi: '多声部总谱', separate: '分轨转谱', quick: '直接转谱' }[mode];
  const lengthSummary =
    maxSeconds === 600
      ? '完整歌曲（最长 10 分钟）'
      : `前 ${maxSeconds < 180 ? `${maxSeconds} 秒` : `${maxSeconds / 60} 分钟`}`;
  const fileSize =
    file &&
    (file.size >= 1024 ** 2
      ? `${(file.size / 1024 ** 2).toFixed(2)} MB`
      : `${Math.max(1, Math.round(file.size / 1024))} KB`);
  const content = (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="选择音乐文件"
        accept="audio/*,.mp4,.mid,.midi,.musicxml,.xml,.mxl,.json,.coro,.pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp,.bmp"
        onChange={(event) => {
          choose(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      {showFile && (
        <button
          className={`dropzone ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!busy) choose(event.dataTransfer.files[0]);
          }}
        >
          <div className="upload-symbol">
            {file ? (
              scoreFile || imageScore ? (
                <FileText size={29} />
              ) : (
                <FileAudio size={29} />
              )
            ) : (
              <UploadSimple size={29} />
            )}
          </div>
          <strong>{file ? file.name : '把音乐拖到这里，或点击选择'}</strong>
          <span>
            {file
              ? `${fileSize} · 点击更换文件`
              : '音频 · PDF / PNG / JPEG 谱页 · MIDI / MusicXML · Coro 工程'}
          </span>
          {!file && <small>音频至多 100 MB · PDF / 图片至多 50 MB · 工程包至多 300 MB</small>}
        </button>
      )}
      {showFile && checking && <p className="workflow-status" role="status">正在核对本机编配…</p>}
      {showFile && confirmed && (
        <div className="workflow-summary" role="status">
          <strong>{confirmed.label}</strong>
          <span>打开已确认的编配副本，或从原录音重新分析。</span>
        </div>
      )}
      {showAudioOptions && lookup?.error && <p className="workflow-status" role="status">{lookup.error}</p>}
      {showAudioOptions && (
        <div className="workflow-summary">
          <strong>{audioSummary}</strong>
          <span>
            {lengthSummary} · {tempo ? `速度提示 ${tempo} BPM` : '自动估计速度'} · 本机转谱
          </span>
          {(isArrangementDraft || (mode === 'multi' && !legacyServer)) && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => chooseMode(isArrangementDraft ? 'multi' : 'arrangement')}
            >
              {isArrangementDraft ? '改为多声部总谱' : '用于阿卡贝拉'}
            </button>
          )}
          {(isArrangementDraft || mode === 'multi') && <span className="import-purpose">
            {isArrangementDraft
              ? '先听校主旋律、叠唱、和弦、低音和鼓点，再按人数生成阿卡贝拉谱。'
              : legacyServer ? '当前引擎不支持编配底稿。请重启新版 Coro 后再做阿卡贝拉编配。'
                : '逐轨转写人声和乐器。要分配双主唱和伴唱，请选「用于阿卡贝拉」。'}
          </span>}
        </div>
      )}
      {showAudioOptions && (
        <details className="workflow-details">
          <summary>转谱设置</summary>
          <div className="mode-options" role="radiogroup" aria-label="转谱方式">
            <button
              className={`mode-option ${isArrangementDraft ? 'selected' : ''}`}
              role="radio"
              aria-checked={isArrangementDraft}
              onClick={() => chooseMode('arrangement')}
              disabled={busy}
            >
              <FileAudio size={21} />
              <div>
                <strong>编配底稿</strong>
                <p>提取主旋律、有依据的和弦、低音、鼓点及伴唱线索，供整曲编配。</p>
              </div>
              <i>{isArrangementDraft && <Check size={13} weight="bold" />}</i>
            </button>
            <button
              className={`mode-option multi-option ${mode === 'multi' ? 'selected' : ''}`}
              role="radio"
              aria-checked={mode === 'multi'}
              onClick={() => chooseMode('multi')}
              disabled={busy}
            >
              <FileText size={21} />
              <div>
                <strong>
                  多声部总谱 <span>实验</span>
                </strong>
                <p>
                  {requestDecoder === 'game'
                    ? '转写人声、钢琴、弦乐和鼓等乐器，保留原音频供听校。'
                    : 'YourMT3+ 联合识别多声部，保留旧引擎原始结果；不使用 GAME。'}
                </p>
              </div>
              <i>{mode === 'multi' && <Check size={13} weight="bold" />}</i>
            </button>
            <button
              className={`mode-option ${mode === 'separate' ? 'selected' : ''}`}
              role="radio"
              aria-checked={mode === 'separate'}
              onClick={() => chooseMode('separate')}
              disabled={busy}
            >
              <Headphones size={21} />
              <div>
                <strong>分轨转谱</strong>
                <p>按人声、鼓、低音、钢琴、吉他及其他六类逐轨转写。弦乐归在其他类。</p>
              </div>
              <i>{mode === 'separate' && <Check size={13} weight="bold" />}</i>
            </button>
            <button
              className={`mode-option ${mode === 'quick' ? 'selected' : ''}`}
              role="radio"
              aria-checked={mode === 'quick'}
              onClick={() => chooseMode('quick')}
              disabled={busy}
            >
              <Waveform size={21} />
              <div>
                <strong>直接转谱</strong>
                <p>直接识别音符，不分乐器。适合清晰的独奏、哼唱和单轨素材。</p>
              </div>
              <i>{mode === 'quick' && <Check size={13} weight="bold" />}</i>
            </button>
          </div>
          <div className="import-settings">
            <label>
              分析长度
              <FieldSelect
                value={maxSeconds}
                onChange={(event) => setMaxSeconds(Number(event.target.value))}
                disabled={busy}
              >
                <option value={30}>前 30 秒 · 快速试用</option>
                <option value={90}>前 90 秒</option>
                <option value={180}>前 3 分钟</option>
                <option value={300}>前 5 分钟</option>
                {(mode === 'multi' || isArrangementDraft) && <option value={600}>完整歌曲 · 最长 10 分钟</option>}
              </FieldSelect>
            </label>
            <label>
              速度提示 <span>可选</span>
              <input
                type="number"
                min={30}
                max={240}
                placeholder="自动估计 BPM"
                value={tempo}
                onChange={(event) => setTempo(event.target.value)}
                disabled={busy}
              />
            </label>
          </div>
          <p className="subtle-note">首轮按恒定速度和 4/4 拍生成草稿。可在谱面调整，原音频也会保留。</p>
          {!isArrangementDraft && <label className="field-label">
            转写版本
            <FieldSelect
              aria-label="转写整理版本"
              value={quality}
              onChange={(event) => setQuality(event.target.value as 'auto' | 'raw')}
              disabled={busy}
            >
              <option value="auto">
                {mode === 'multi'
                  ? 'GAME Medium 主旋律与伴奏分轨核对'
                  : '生成节拍 / 主旋律 / 钢琴整理提案（保留原始结果）'}
              </option>
              <option value="raw">旧引擎原始转写（不使用 GAME）</option>
            </FieldSelect>
          </label>}
          {separateAuto && (
            <>
              <label className="field-label">
                主唱分段
                <FieldSelect
                  aria-label="主唱分段策略"
                  value={decoder}
                  onChange={(event) => setChosenDecoder(event.target.value as VocalDecoder)}
                  disabled={busy}
                >
                  <option value="game">GAME Medium · 跟唱谱</option>
                  <option value="phoneme" disabled={!phonemeReady}>
                    {phonemeReady
                      ? '发音边界 · 实验性：区分同音重唱，保留原声起止'
                      : '发音边界 · 本机引擎未就绪'}
                  </option>
                  <option value="rosvot" disabled={!rosvotReady}>
                    {rosvotReady
                      ? '词音节奏：学习演唱边界，再联合整理记谱节奏'
                      : '词音节奏 · 本机 ROSVOT 未就绪'}
                  </option>
                  <option value="standard">基础分段：较少音符，保留作对照</option>
                  <option value="legato">细节提案：时长约束分段，保留更多旋律变化</option>
                  <option value="acoustic">声学起止对照：保留更多音高变化，可能产生碎音</option>
                </FieldSelect>
                <small>
                  {decoder === 'game'
                    ? '固定 Medium 8 步，从总人声提一条旋律候选，不区分成员。轮唱时可以换人接句，叠唱时可能跟到和声。'
                    : decoder === 'phoneme'
                      ? '需安装可选发音边界引擎。已用人工标注清唱对照，复杂混音仍需校对；不会生成歌词。'
                      : decoder === 'rosvot'
                        ? '本机 ROSVOT/RWBD 辨识词音，再按原声对齐起止；保留重复吐字和原始候选，不生成歌词。'
                        : decoder === 'acoustic'
                          ? '在人审清唱留出集改善了音符起止；复杂混音仍需校对，不补缺失音高。'
                          : decoder === 'legato'
                            ? '细节提案可能增加短音符，建议对照基础分段和原声。'
                            : '用音高和起止信号分段，复杂混音仍需校对。'}
                </small>
              </label>
              <label className="field-label">
                独立音高校验
                <FieldSelect
                  aria-label="主唱独立校验范围"
                  value={verification}
                  onChange={(event) => setVerification(event.target.value as 'full' | 'sampled')}
                  disabled={busy}
                >
                  <option value="full">完整核对所选分析段 · 较慢，标记模型分歧</option>
                  <option value="sampled">仅抽样核对 · 较快，未抽样部分未验证</option>
                </FieldSelect>
                <small>用另一模型核对分离后的主唱音高，不改写音符；模型一致不等于谱面准确。</small>
              </label>
            </>
          )}
          {mode==='multi' && requestDecoder==='game' && <label className="check-option">
            <input type="checkbox" checked={branchScores} disabled={busy} onChange={e=>setBranchScores(e.target.checked)}/>
            <span>保留主唱与伴唱分谱对照<br/><small>{lyricsLrc.trim()
              ? '保留歌词对齐结果，另外识别两份无词谱供听校。'
              : '分轨可用时会自动和总人声核对主旋律。勾选后可按小节查看两份无词谱。'}</small></span>
          </label>}
          {mode==='multi' && requestDecoder==='game' && ready('separatorCrosscheck') && <label className="check-option">
            <input type="checkbox" checked={vocalCrosscheck} disabled={busy} onChange={e=>setVocalCrosscheck(e.target.checked)}/>
            <span>本机非商业研究：交叉核对主唱/伴唱分轨<br/><small>额外跑一套模型，可能增加数分钟。若两者把同一声音分到相反声部，完整落在分歧段内的发音默认不进新 Solo；原谱保留，可单听核对。</small></span>
          </label>}
          {requestDecoder === 'game' && (
            <details className="field-label">
              <summary>歌词辅助（可选）</summary>
              <label className="field-label">
                逐句中文歌词 · LRC
                <textarea
                  aria-label="逐句中文歌词 LRC"
                  rows={4}
                  value={lyricsLrc}
                  onChange={(event) => setLyricsLrc(event.target.value)}
                  disabled={busy}
                  placeholder={'[00:18.20]这一句歌词\n[00:23.50]下一句歌词'}
                />
                <small>不填时按音频推断。填写后额外对齐字界，辅助区分重唱与转音；不读取参考谱音符。</small>
              </label>
            </details>
          )}
        </details>
      )}
      {showAudioOptions && (
        <div className={`engine-status ${sourceReady ? 'ready' : ''}`} role="status">
          <span className="status-dot" />
          {healthError
            ? '本地引擎未连接。请在项目目录执行 npm start；乐谱导入仍可用。'
            : !health
              ? '检查本地音频引擎…'
              : isArrangementDraft
                ? sourceReady
                  ? '编配底稿引擎就绪 · Demucs + Beat This! + GAME Medium（8 步）'
                  : '编配底稿需要本机 Demucs、Beat This!、GAME Medium 与 FFmpeg。'
                : sourceReady
                ? mode === 'multi'
                  ? requestDecoder === 'game'
                    ? 'GAME Medium 人声 + YourMT3+ 伴奏 · 本机运行'
                    : 'YourMT3+ 原始转写 · 未使用 GAME'
                  : `本地引擎就绪 · ${requestDecoder === 'game' ? 'GAME Medium + ' : ''}Basic Pitch${mode === 'separate' ? ' + Demucs' : ''}${quality === 'auto' && ready('quality') ? ' + 主唱 / 拍点整理' : ''}`
                : requestDecoder === 'game' && !gameReady
                  ? 'GAME Medium、分轨或节拍模型未就绪；不会改用旧人声模型。'
                  : mode === 'multi'
                    ? '实验引擎未安装，请运行 scripts/setup-yourmt3.sh（先阅读许可说明）。'
                    : requestDecoder === 'phoneme' && !phonemeReady
                      ? '发音边界环境未就绪，请运行 bash scripts/setup-phoneme.sh 和 bash scripts/setup-audio-quality.sh。'
                      : requestDecoder === 'rosvot' && !rosvotReady
                        ? '词音节奏环境未就绪，请运行 bash scripts/setup-rosvot.sh 和 bash scripts/setup-audio-quality.sh。'
                        : '模型尚未就绪，请先运行 scripts/setup-audio.sh。'}
        </div>
      )}
      {showFile && imageScore && (
        <section className="omr-options">
          <div className="import-note">
            <FileText size={22} />
            <p>
              本机识别印刷五线谱，保留原页供校对。
              {/\.pdf$/i.test(file?.name ?? '') && ` PDF 超过 ${OMR_MAX_PAGES} 页时，请指定识别区间。`}
            </p>
          </div>
          <details className="workflow-details">
            <summary>{/\.pdf$/i.test(file?.name ?? '') ? '页码与识谱设置' : '识谱设置'}</summary>
            {/\.pdf$/i.test(file?.name ?? '') && (
              <div className="import-settings">
                <label>
                  起始页
                  <input
                    type="number"
                    aria-label="识谱起始页"
                    min={1}
                    max={200}
                    value={firstPage}
                    onChange={(event) => setFirstPage(Number(event.target.value))}
                    disabled={busy}
                  />
                </label>
                <label>
                  结束页（可选）
                  <input
                    type="number"
                    aria-label="识谱结束页"
                    min={firstPage}
                    max={Math.min(200, firstPage + OMR_MAX_PAGES - 1)}
                    value={lastPage}
                    placeholder={`全部，最多 ${OMR_MAX_PAGES} 页`}
                    onChange={(event) => setLastPage(event.target.value)}
                    disabled={busy}
                  />
                </label>
              </div>
            )}
            <div className="import-settings">
              <label style={{ gridColumn: '1 / -1' }}>
                识谱引擎
                <FieldSelect
                  aria-label="识谱引擎"
                  value={omrEngine}
                  onChange={(event) => setOmrEngine(event.target.value as OmrEngine)}
                  disabled={busy}
                >
                  <option value="auto">
                    {homrReady && audiverisReady ? '自动 · 优先 homr，可回退到 Audiveris'
                      : homrReady ? '自动 · homr'
                      : audiverisReady ? '自动 · Audiveris（homr 未就绪）' : '自动选择可用引擎'}
                  </option>
                  <option value="homr" disabled={!omrReady('homr')}>
                    {omrReady('homr')
                      ? 'homr：扫描 / 照片更稳，可读歌词与和弦'
                      : 'homr · 未安装（scripts/setup-omr-homr.sh）'}
                  </option>
                  <option value="audiveris" disabled={!omrReady('audiveris')}>
                    {omrReady('audiveris')
                      ? 'Audiveris · 矢量乐队谱，按印刷谱表名和鼓件归轨'
                      : 'Audiveris · 未安装（scripts/setup-omr.sh）'}
                  </option>
                </FieldSelect>
              </label>
            </div>
            {activeOmrEngine === 'homr' && (
              <label className="check-option">
                <SettingSwitch
                  checked={textLayer}
                  onChange={checked => setTextLayer(checked)}
                  disabled={busy}
                />
                读取歌词、和弦与声部名（homr，默认开启；照片和扫描仍可能读错字或错位，请对照原图校对）
              </label>
            )}
            {activeOmrEngine === 'audiveris' && (
              <label className="check-option">
                <SettingSwitch
                  checked={readText}
                  onChange={checked => setReadText(checked)}
                  disabled={busy}
                />
                尝试文字 / 歌词 OCR（实验，仅 Audiveris）
              </label>
            )}
          </details>
          <div className={`engine-status ${ready('omr') ? 'ready' : ''}`} role="status">
            <span className="status-dot" />
            {ready('omr')
              ? omrEngine === 'auto' && !homrReady && audiverisReady
                ? '自动识谱将使用 Audiveris · 本机 homr 未就绪'
                : `本次识谱 · ${activeOmrEngine === 'homr' ? 'homr' : 'Audiveris'}`
              : healthError
                ? '本地引擎未连接，请运行 npm start。'
                : !health
                  ? '检查本地识谱引擎…'
                  : '本地识谱引擎未就绪，请运行 scripts/setup-omr.sh。'}
          </div>
        </section>
      )}
      {showFile &&
        file &&
        !directImport && !checking &&
        (healthError || Boolean(health && (imageScore ? !ready('omr') : !sourceReady))) && (
          <button className="text-button workflow-health-retry" onClick={checkHealth}>
            重新检查本地引擎
          </button>
        )}
      {showFile && scoreFile && (
        <div className="import-note">
          <FileText size={22} />
          <p>
            {/\.coro$/i.test(file?.name ?? '')
              ? '打开包内的工程、编配和素材。当前工程会先保存到工程库。'
              : '打开为可编辑乐谱。当前工程会先保存到工程库。'}
          </p>
        </div>
      )}
      {(busy || job) && (
        <div className="job-progress">
          <section role="status" aria-label="导入状态">
            {!(directImport && !job) && <JobStateLine status={jobState} title={recognition} detail={phase} percent={percent} />}
            <JobStateLine status={openFailed ? 'failed' : opening || (busy && directImport && !job) ? 'running' : 'pending'} title="打开工程"
              detail={openFailed ? '打开失败，可重试' : opening || (busy && directImport && !job) ? '正在保存并打开…' : needsTempo ? '等待确认速度' : jobState === 'failed' || jobState === 'cancelled' ? '未打开' : '等待识别结果'} />
          </section>
          {file && <p className="workflow-filename">{file.name}</p>}
          {percent !== undefined && <progress value={percent} max={100} aria-label="识别进度" />}
          {job?.message && <p>{job.message}</p>}
          {busy && job && (
            <p>
              {canDismiss
                ? '可以先返回工作台。稍后从工作台继续查看，刷新后也能恢复。'
                : '本次任务无法在浏览器中保留，请保持窗口开启。'}
            </p>
          )}
          {busy && job && (
            <button className="text-button" disabled={stopping} onClick={() => void stop()}>
              {stopping ? '正在取消…' : jobKind.current === 'omr' ? '取消识谱' : '取消分析'}
            </button>
          )}
        </div>
      )}
      {!busy && job?.status === 'cancelled' && (
        <p className="workflow-status" role="status">
          已取消任务。可以更换文件或重新开始。
        </p>
      )}
      {completedJob && needsTempo && (
        <section className="tempo-confirm" aria-label="确认速度">
          <strong>原谱未标注速度</strong>
          <p>有参考速度时可以现在填写，也可以先用 100 BPM 打开，之后再从播放栏调整。</p>
          <label>
            速度（四分音符 / 分钟）
            <input
              type="number"
              min={10}
              max={500}
              step={1}
              value={tempoChoice}
              placeholder="例如 65"
              autoFocus
              disabled={opening}
              onChange={(event) => setTempoChoice(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void confirmTempo(tempoChoice === '')}
            />
          </label>
        </section>
      )}
      {error && (
        <div className="error-message" role="alert">
          <WarningCircle size={19} />
          <span>{error}</span>
        </div>
      )}
      <div className="modal-actions">
        {completedJob ? (
          <>
            <button className="text-button" disabled={opening} onClick={discardResult}>
              放弃此次导入
            </button>
            <button
              className="primary-button"
              disabled={opening}
              onClick={() =>
                needsTempo ? void confirmTempo(tempoChoice === '') : void openResult(completedJob)
              }
            >
              {opening ? '正在打开…' : openFailed ? '重试打开' : needsTempo && !tempoChoice ? '以 100 BPM 打开' : '打开识别结果'}{' '}
              <ArrowRight size={18} />
            </button>
          </>
        ) : busy ? (
          <button className="secondary-button" onClick={close} disabled={!canDismiss || stopping}>
            返回工作台
          </button>
        ) : (
          <>
            {match ? (
              <button className="text-button" onClick={() => { parsedFile.current = undefined; setTranscribeAgain(!transcribeAgain); setError(''); }}>
                {confirmed ? '从录音重新分析' : '返回确认版'}
              </button>
            ) : <button className="text-button" onClick={onDemo}>先体验原创示例</button>}
            {file && !checking && (
              <button
                className="primary-button"
                onClick={() => void begin()}
                disabled={imageScore ? !ready('omr') : !directImport && !sourceReady}
              >
                {confirmed ? '打开确认版' : scoreFile ? '导入乐谱' : imageScore ? '识别并生成乐谱' : isArrangementDraft ? '生成编配底稿' : '开始转谱'} <ArrowRight size={18} />
              </button>
            )}
          </>
        )}
      </div>
      <div className="privacy-line">
        <LockKey size={14} />
        <span>文件在这台电脑处理 · 无需账号</span>
      </div>
    </>
  );
  return (
    <Modal title="导入音频或乐谱" onClose={close} wide>
      <div className="workflow workflow-import">{content}</div>
    </Modal>
  );
}
