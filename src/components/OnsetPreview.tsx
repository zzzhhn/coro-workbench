import { useEffect, useMemo, useRef, useState } from 'react';
import { OnsetPreviewPlayer, PlaybackEngine, type OnsetPreviewMode } from '../lib/audio';
import { pitchName } from '../lib/music';
import { selectOnsetPreview } from '../lib/onsetPreview';
import { resolveLocalAsset } from '../lib/projectBundle';
import type { ScoreProject } from '../lib/types';
import Modal from './Modal';
import './onset-preview.css';

type Props = { source: ScoreProject; onBeforePlay?: () => void };
type Preview = NonNullable<ReturnType<typeof selectOnsetPreview>>;
type Activity = 'preparing' | 'playing' | 'recording';
const modes: Record<OnsetPreviewMode, string> = { written: 'A · 原谱', measured: 'B · 测得的滑音' };

export default function OnsetPreview({ source, onBeforePlay }: Props) {
  const preview = useMemo(() => selectOnsetPreview(source), [source]);
  const [openedFor, setOpenedFor] = useState<ScoreProject>();
  if (!preview) return null;
  return <>
    <button type="button" className="secondary-button onset-preview-open" onClick={() => setOpenedFor(source)}>
      试听起音滑音
    </button>
    {openedFor === source && <OnsetPreviewDialog source={source} preview={preview}
      onBeforePlay={onBeforePlay} onClose={() => setOpenedFor(undefined)} />}
  </>;
}

function OnsetPreviewDialog({ source, preview, onBeforePlay, onClose }: Props & {
  preview: Preview;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<OnsetPreviewMode>('written');
  const [activity, setActivity] = useState<Activity>();
  const [error, setError] = useState('');
  const [recordingUrl, setRecordingUrl] = useState<string>();
  const audio = useRef<{ comparison: OnsetPreviewPlayer; recording: PlaybackEngine } | undefined>(undefined);
  const token = useRef(0);
  const clip = preview.clips[index];
  const marker = useRef<'started' | 'pending' | undefined>(undefined);
  const bar = source.timeSignature[0] * 4 / source.timeSignature[1];
  const stem = source.originalAudio && preview.part.stemUrl;

  function stop() {
    token.current++;
    marker.current = undefined;
    audio.current?.comparison.stop();
    audio.current?.recording.pause();
    setActivity(undefined);
  }

  useEffect(() => {
    const comparison = new OnsetPreviewPlayer();
    const recording = new PlaybackEngine();
    audio.current = { comparison, recording };
    const unsubscribe = recording.subscribe(({ playing }) => {
      if (marker.current === undefined) return;
      if (playing) marker.current = 'started';
      else if (marker.current === 'started') {
        marker.current = undefined;
        setActivity(undefined);
      }
    });
    const hidden = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      token.current++;
      marker.current = undefined;
      document.removeEventListener('visibilitychange', hidden);
      unsubscribe();
      comparison.dispose();
      recording.dispose();
      audio.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!stem) return;
    if (!stem.startsWith('local:')) {
      setRecordingUrl(stem);
      return;
    }
    let current = true;
    let temporary: string | undefined;
    void resolveLocalAsset(stem).then(url => {
      temporary = url.startsWith('blob:') ? url : undefined;
      if (current) setRecordingUrl(url);
      else if (temporary) URL.revokeObjectURL(temporary);
    }).catch(() => undefined);
    return () => {
      current = false;
      if (temporary) URL.revokeObjectURL(temporary);
    };
  }, [stem]);

  async function play() {
    const player = audio.current?.comparison;
    if (!player) return;
    stop();
    onBeforePlay?.();
    setError('');
    setActivity('preparing');
    const request = token.current;
    player.select(mode);
    try {
      await player.play(source, preview.part, clip, () => {
        if (request === token.current) setActivity(undefined);
      });
      if (request === token.current) setActivity('playing');
    } catch {
      if (request === token.current) {
        stop();
        setError('合成试听未能播放，请检查本机音色与音频输出。');
      }
    }
  }

  async function playRecording() {
    const player = audio.current?.recording;
    if (!player || !recordingUrl || !source.originalAudio) return;
    stop();
    onBeforePlay?.();
    setError('');
    setActivity('recording');
    const request = token.current;
    marker.current = 'pending';
    const audioTempo = source.originalAudio.tempo ?? source.tempo;
    const audioStart = -source.originalAudio.offsetSeconds * audioTempo / 60;
    const start = Math.max(clip.from, audioStart);
    try {
      if (start >= clip.to) throw new Error('No recording in this excerpt');
      await player.play(source, { mode: 'source', sourceUrl: recordingUrl, startBeat: start, stopAt: clip.to,
        loop: false, loopStart: start, loopEnd: clip.to, countIn: false, metronome: false });
    } catch {
      if (request === token.current) {
        stop();
        setError('这段原始人声分轨无法播放。');
      }
    }
  }

  return <Modal title="起音滑音试听" onClose={onClose}>
    <section className="onset-preview">
      <p>A、B 使用同一段主唱谱和相同音色。播放中可在同一位置切换，听起音如何滑入谱上的音高。</p>
      <label className="onset-preview-clip">
        滑音位置
        <select value={index} onChange={event => {
          stop();
          setError('');
          setIndex(Number(event.target.value));
        }}>
          {preview.clips.map((item, itemIndex) => {
            const measure = Math.floor(item.note.start / bar) + 1;
            const beat = (item.note.start % bar) + 1;
            const direction = item.gesture.direction === 'up' ? '向上' : '向下';
            return <option key={item.note.id} value={itemIndex}>
              第 {measure} 小节 · 第 {Number(beat.toFixed(2))} 拍 · {pitchName(item.note.midi)} · {direction}
            </option>;
          })}
        </select>
      </label>
      <div className="onset-preview-compare" role="group" aria-label="合成对照">
        {(Object.entries(modes) as [OnsetPreviewMode, string][]).map(([value, label]) =>
          <button key={value} type="button" className="secondary-button" aria-pressed={mode === value} onClick={() => {
            setMode(value);
            audio.current?.comparison.select(value);
          }}>{label}</button>)}
      </div>
      <div className="onset-preview-actions">
        <button type="button" className="primary-button" onClick={() => activity && activity !== 'recording' ? stop() : void play()}>
          {activity === 'preparing' ? '取消载入' : activity === 'playing' ? '停止合成试听' : '播放合成试听'}
        </button>
        {recordingUrl && <button type="button" className="secondary-button" onClick={() => activity === 'recording' ? stop() : void playRecording()}>
          {activity === 'recording' ? '停止原始人声' : '听原始人声分轨'}
        </button>}
      </div>
      {activity === 'preparing' && <p role="status">正在准备试听音色…</p>}
      {error && <p className="onset-preview-error" role="alert">{error}</p>}
    </section>
  </Modal>;
}
