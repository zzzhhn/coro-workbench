import { useState } from 'react';
import {
  ArrowDown,
  Check,
  FileCode,
  FilePdf,
  FloppyDisk,
  MusicNotes,
  SpeakerHigh,
  WarningCircle,
  VideoCamera,
  Package,
} from '@phosphor-icons/react';
import Modal from './Modal';
import type { ScoreProject } from '../lib/types';
import { toAbc, toMidi, toMusicXml } from '../lib/music';
import { downloadFile, serializeProject, type WorkspaceState } from '../lib/storage';
import { renderProjectAudio } from '../lib/audio';
import { createProjectBundle } from '../lib/projectBundle';
import { recordBundleExport } from '../lib/library';
import type { VideoJob } from '../lib/video';
import './workflows.css';

const formats = {
  musicxml: { label: 'MusicXML', detail: '可在 MuseScore、Dorico 或 Sibelius 中继续编辑。', Icon: FileCode },
  midi: { label: 'MIDI', detail: '包含多轨音符、速度和乐器程序。', Icon: MusicNotes },
  pdf: { label: 'PDF 乐谱', detail: '分页矢量乐谱，内嵌中文字体。', Icon: FilePdf },
  abc: { label: 'ABC 乐谱源码', detail: 'ChordHold 沿用的可读记谱格式。', Icon: FileCode },
  wav: { label: '排练音频 WAV', detail: '用乐谱渲染所选声部的排练音频。', Icon: SpeakerHigh },
  mp4: { label: '排练视频 MP4', detail: '1080p 谱面与排练音轨，由本机编码。', Icon: VideoCamera },
  bundle: {
    label: '便携工程 .coro',
    detail: '包含原曲、编配和可用的原音频或原谱页，可在另一台电脑继续编辑。',
    Icon: Package,
  },
  json: { label: 'Coro 工程 JSON', detail: '保留当前谱的编辑数据。原音频与原谱页需另存。', Icon: FloppyDisk },
};
type ExportFormat = keyof typeof formats;
const groups = [
  { label: '乐谱', ids: ['musicxml', 'pdf', 'midi', 'abc'] },
  { label: '排练', ids: ['wav', 'mp4'] },
  { label: '工程', ids: ['bundle', 'json'] },
] as const;

export default function ExportDialog({
  project,
  workspace,
  initialFormat = 'musicxml',
  recordInLibrary = true,
  onClose,
  onDone,
}: {
  project: ScoreProject;
  workspace?: WorkspaceState;
  initialFormat?: ExportFormat;
  recordInLibrary?: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [format, setFormat] = useState<ExportFormat>(initialFormat);
  const [partId, setPartId] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [includeStems, setIncludeStems] = useState(false);
  const [videoJob, setVideoJob] = useState<VideoJob>();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState('');
  const wholeProject = format === 'bundle' || format === 'json';
  const hasStems = [workspace?.source ?? project, workspace?.arrangement, workspace?.comparison].some(
    (score) =>
      score &&
      (score.parts.some((part) => part.stemUrl) ||
        score.source.analysis?.quality?.leadAudioUrl ||
        score.source.analysis?.quality?.backingAudioUrl),
  );
  const close = () => {
    if (!busy && !stopping) onClose();
  };
  const exportFile = async () => {
    if (busy || stopping) return;
    setBusy(true);
    setError('');
    setNotice('');
    setProgress('准备导出…');
    const name =
      (format === 'bundle' ? (workspace?.source.title ?? project.title) : project.title)
        .replace(/[\\/:*?"<>|]/g, '-')
        .slice(0, 100) || 'Coro';
    const part = project.parts.find((candidate) => candidate.id === partId);
    const ids = part ? [part.id] : undefined;
    const suffix = part ? `-${part.shortName.replace(/[\\/:*?"<>|]/g, '-') || 'part'}` : '';
    let activeVideo = videoJob;
    try {
      if (format === 'musicxml')
        downloadFile(
          toMusicXml(project, ids),
          `${name}${suffix}.musicxml`,
          'application/vnd.recordare.musicxml+xml',
        );
      else if (format === 'midi') downloadFile(toMidi(project, ids), `${name}${suffix}.mid`, 'audio/midi');
      else if (format === 'json')
        downloadFile(serializeProject(project), `${name}.coro.json`, 'application/json');
      else if (format === 'bundle') {
        const state = workspace ?? {
          source: project,
          active: 'source' as const,
          savedAt: new Date().toISOString(),
        };
        const archive = await createProjectBundle(state, includeStems && Boolean(hasStems), setProgress);
        downloadFile(archive, `${name}.coro`, 'application/zip');
        try {
          if (recordInLibrary) await recordBundleExport(state);
        } catch {
          onDone('便携工程已发起下载。工程库未能记录导出时间，请确认文件已保存。');
          onClose();
          return;
        }
      } else if (format === 'abc')
        downloadFile(toAbc(project, ids).abc, `${name}${suffix}.abc`, 'text/vnd.abc');
      else if (format === 'wav') {
        setProgress('正在合成排练音频…');
        const rendered = await renderProjectAudio(project, ids);
        downloadFile(rendered.bytes, `${name}${suffix}-rehearsal.wav`, 'audio/wav');
      } else if (format === 'pdf') {
        setProgress('正在排版并生成 PDF…');
        const { renderScorePdf } = await import('../lib/pdf');
        downloadFile(await renderScorePdf(project, ids), `${name}${suffix}.pdf`, 'application/pdf');
      } else if (format === 'mp4') {
        const { createVideoPackage, startVideoExport, getVideoJob } = await import('../lib/video');
        if (!activeVideo) {
          const archive = await createVideoPackage(project, ids, setProgress);
          activeVideo = await startVideoExport(archive);
          setVideoJob(activeVideo);
        }
        while (activeVideo.status === 'queued' || activeVideo.status === 'running') {
          setProgress(`${activeVideo.message} ${Math.round(activeVideo.progress)}%`);
          await new Promise((resolve) => setTimeout(resolve, 700));
          activeVideo = await getVideoJob(activeVideo.id);
          setVideoJob(activeVideo);
        }
        if (activeVideo.status === 'cancelled') {
          setVideoJob(undefined);
          setNotice('视频编码已取消。');
          return;
        }
        if (activeVideo.status !== 'complete' || !activeVideo.downloadUrl) {
          setVideoJob(undefined);
          throw new Error(activeVideo.error ?? activeVideo.message ?? '视频导出失败。');
        }
        setProgress('正在读取生成的视频…');
        const response = await fetch(activeVideo.downloadUrl);
        if (!response.ok) throw new Error('视频已生成，暂时无法读取文件。请重试下载。');
        downloadFile(await response.blob(), `${name}${suffix}-rehearsal.mp4`, 'video/mp4');
      }
      onDone('已发起下载，请在浏览器中查看。');
      onClose();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '导出失败，请重试。';
      if (activeVideo && /找不到.*任务|404|Not Found/i.test(message)) setVideoJob(undefined);
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  const cancelVideo = async () => {
    if (!videoJob || stopping) return;
    setStopping(true);
    try {
      const { cancelVideoJob } = await import('../lib/video');
      const result = await cancelVideoJob(videoJob.id);
      if (!busy && result.status === 'cancelled') {
        setVideoJob(undefined);
        setError('');
        setNotice('视频编码已取消。');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '取消失败，请重试。');
    } finally {
      setStopping(false);
    }
  };
  const encoding = videoJob?.status === 'queued' || videoJob?.status === 'running';
  const content = (
    <>
      <div className="export-groups" role="radiogroup" aria-label="导出格式">
        {groups.map(({ label, ids }) => (
          <div className="export-group" key={label}>
            <h3>{label}</h3>
            <div className="export-formats">
              {ids.map((id) => {
                const { label: formatLabel, detail, Icon } = formats[id];
                return (
                  <button
                    key={id}
                    className={`export-format ${format === id ? 'selected' : ''}`}
                    role="radio"
                    aria-label={`${formatLabel} ${detail}`}
                    aria-checked={format === id}
                    onClick={() => {
                      setFormat(id);
                      setError('');
                      setNotice('');
                    }}
                    disabled={busy || stopping || Boolean(videoJob)}
                  >
                    <Icon size={19} />
                    <strong>{formatLabel}</strong>
                    {format === id && <Check size={16} />}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="subtle-note">{formats[format].detail}</p>
      {!wholeProject && project.parts.length > 1 && (
        <label className="field-label">
          导出范围
          <select
            aria-label="导出声部"
            value={partId}
            disabled={busy || stopping || Boolean(videoJob)}
            onChange={(event) => setPartId(event.target.value)}
          >
            <option value="all">完整总谱 · {project.parts.length} 个声部</option>
            {project.parts.map((part) => (
              <option key={part.id} value={part.id}>
                {part.name}
              </option>
            ))}
          </select>
          <small>导出按这里选择的声部生成，不受播放时的静音或独奏影响。</small>
        </label>
      )}
      {format === 'bundle' && hasStems && (
        <label className="check-option">
          <input
            type="checkbox"
            checked={includeStems}
            onChange={(event) => setIncludeStems(event.target.checked)}
            disabled={busy}
          />
          包含分离音轨（会增加文件大小）
        </label>
      )}
      {format === 'bundle' && <p className="subtle-note">模型证据仍留在原工作台。请确认下载文件已保存。</p>}
      {error && (
        <div className="error-message" role="alert">
          <WarningCircle size={19} />
          {error}
        </div>
      )}
      {(busy || notice) && (
        <p className="export-progress" role="status">
          {busy ? progress : notice}
        </p>
      )}
      <div className="modal-actions">
        {encoding ? (
          <button className="secondary-button" onClick={() => void cancelVideo()} disabled={stopping}>
            {stopping ? '正在取消…' : '取消视频编码'}
          </button>
        ) : (
          <button className="secondary-button" onClick={close} disabled={busy || stopping}>
            返回
          </button>
        )}
        <button className="primary-button" onClick={() => void exportFile()} disabled={busy || stopping}>
          {busy
            ? '正在导出…'
            : videoJob?.status === 'complete'
              ? '重试下载'
              : videoJob
                ? '查看编码进度'
                : '导出文件'}
          <ArrowDown size={17} />
        </button>
      </div>
    </>
  );
  return (
    <Modal title="导出" onClose={close}>
      <div className="workflow workflow-export">{content}</div>
    </Modal>
  );
}
