import { DownloadSimple, Pause, Play } from '@phosphor-icons/react';
import type { PlaybackMode } from '../lib/audio';
import Modal from './Modal';
import Waveform, { timeLabel } from './Waveform';

interface Stem {
  url: string;
  name: string;
}

interface Props {
  original?: string;
  stems: Stem[];
  mode: PlaybackMode;
  stemUrl?: string;
  duration: number;
  peaks: number[];
  progress: number;
  playing: boolean;
  busy: boolean;
  onMode: (mode: PlaybackMode, stem?: Stem) => void;
  onPlay: () => void;
  onSeek: (fraction: number) => void;
  onDownload: () => void;
  onClose: () => void;
}

export default function SourceReference({
  original, stems, mode, stemUrl, duration, peaks, progress, playing, busy,
  onMode, onPlay, onSeek, onDownload, onClose,
}: Props) {
  return (
    <Modal title="原声对照" onClose={onClose}>
      <div className="recording-comparison">
        <fieldset>
          <legend>试听来源</legend>
          <label><input type="radio" name="comparison-track" checked={mode === 'score'}
            onChange={() => onMode('score')} />谱面</label>
          {original && <label><input type="radio" name="comparison-track" checked={mode === 'source' && !stemUrl}
            onChange={() => onMode('source')} />原录音 <small>{original}</small></label>}
          {stems.map(stem => <label key={stem.url}><input type="radio" name="comparison-track"
            checked={mode === 'source' && stemUrl === stem.url} onChange={() => onMode('source', stem)} />
            {stem.name}分轨</label>)}
        </fieldset>
        {original && <>
          <div className="recording-position"><span>原录音时间轴</span>
            <span>{timeLabel(progress * duration)} / {timeLabel(duration)}</span></div>
          <Waveform duration={duration} peaks={peaks} progress={progress} onSeek={onSeek} disabled={false} />
        </>}
        <div className="recording-actions">
          <button className="primary-button" disabled={busy} onClick={onPlay}>
            {playing ? <Pause size={16} /> : <Play size={16} />}{playing ? '暂停' : '从当前位置播放'}
          </button>
          {original && <button className="text-button" onClick={onDownload}><DownloadSimple size={16} />下载原录音</button>}
        </div>
      </div>
    </Modal>
  );
}
