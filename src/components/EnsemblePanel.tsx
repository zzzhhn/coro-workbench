import { Eye, Plus } from '@phosphor-icons/react';
import { useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { ScorePart, ScoreProject } from '../lib/types';
import { beatsPerBar } from '../lib/music';
import { partActivity, partRoleName } from './workspaceView';

interface Props {
  project: ScoreProject;
  selectedPartId: string;
  visiblePartId: string;
  sourceMode: boolean;
  onSelect: (partId: string) => void;
  onLevel: (partId: string, volume: number) => void;
  onMix: (partId: string, patch: Partial<ScorePart>) => void;
  onView: (partId: string) => void;
  onAdd: () => void;
}

// Send every input to Web Audio. Avoid rebuilding the whole score and its
// review index for every pixel while dragging a channel fader.
function ChannelFader({ part, onLevel, onMix }: Pick<Props, 'onLevel' | 'onMix'> & { part: ScorePart }) {
  const dragging = useRef(false);
  const [draft, setDraft] = useState<number>();
  const finish = (input: HTMLInputElement) => {
    if (!dragging.current) return;
    dragging.current = false;
    setDraft(undefined);
    if (input.valueAsNumber !== part.volume) onMix(part.id, { volume: input.valueAsNumber });
  };
  return <input type="range" min={0} max={1} step={0.01}
    value={draft ?? part.volume} aria-label={`${part.name} 音量`}
    aria-valuetext={`${Math.round((draft ?? part.volume) * 100)}%`}
    onPointerDown={event => {
      if (event.button !== 0) return;
      dragging.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onChange={event => {
      const volume = event.currentTarget.valueAsNumber;
      onLevel(part.id, volume);
      if (dragging.current) setDraft(volume);
      else onMix(part.id, { volume });
    }}
    onLostPointerCapture={event => finish(event.currentTarget)}
    onPointerUp={event => finish(event.currentTarget)}
    onPointerCancel={event => finish(event.currentTarget)}
    onBlur={event => finish(event.currentTarget)}
  />;
}

export default function EnsemblePanel({
  project,
  selectedPartId,
  visiblePartId,
  sourceMode,
  onSelect,
  onMix,
  onLevel,
  onView,
  onAdd,
}: Props) {
  const activity = useMemo(
    () =>
      new Map(
        project.parts.map((part) => [part.id, partActivity(part, project.measures * beatsPerBar(project))]),
      ),
    [project],
  );
  const solo = project.parts.some((part) => part.solo);
  return (
    <section className="ensemble-panel" aria-label="声部与混音">
      <div className="panel-section-heading">
        <h2>
          声部与混音 <span>{project.parts.length}</span>
        </h2>
        <button className="icon-button" aria-label="添加声部" title="添加声部" onClick={onAdd}>
          <Plus size={17} />
        </button>
      </div>
      <div className="part-list">
        {project.parts.map((part) => (
          <div
            key={part.id}
            className={`part-channel ${selectedPartId === part.id ? 'selected' : ''} ${part.muted || (solo && !part.solo) ? 'muted' : ''}`}
            style={{ '--channel-color': part.color } as CSSProperties}
          >
            <button
              className="part-select"
              aria-pressed={selectedPartId === part.id}
              onClick={() => onSelect(part.id)}
            >
              <span className="part-monogram">{part.shortName.replace(/\.$/, '').slice(0, 3)}</span>
              <span className="part-name">
                <strong>{part.name.split(' · ')[0]}</strong>
                <small>
                  {partRoleName(part)}
                  <span>{part.notes.filter((note) => note.midi !== null).length} 音</span>
                </small>
              </span>
            </button>
            <div className="part-activity" role="img" aria-label={`${part.name} 音符分布`}>
              {activity.get(part.id)?.map((value, index) => (
                <i
                  key={index}
                  style={{
                    height: `${Math.max(12, value * 100)}%`,
                    opacity: value ? 0.42 + value * 0.5 : 0.1,
                  }}
                />
              ))}
            </div>
            <div className="channel-controls">
              <button
                aria-label={`${part.name} 静音`}
                title="静音"
                aria-pressed={part.muted}
                className={part.muted ? 'toggled' : ''}
                onClick={() => onMix(part.id, { muted: !part.muted })}
              >
                M
              </button>
              <button
                aria-label={`${part.name} 独奏`}
                title="独奏（可多选）"
                aria-pressed={part.solo}
                className={part.solo ? 'solo-on' : ''}
                onClick={() => onMix(part.id, { solo: !part.solo })}
              >
                S
              </button>
              <ChannelFader part={part} onLevel={onLevel} onMix={onMix} />
              <button
                className={`channel-isolate ${visiblePartId === part.id ? 'view-on' : ''}`}
                aria-label={`单独阅览 ${part.name}`}
                aria-pressed={visiblePartId === part.id}
                title="仅看此声部，不改变混音"
                onClick={() => onView(part.id)}
              >
                <Eye size={15} />
              </button>
            </div>

          </div>
        ))}
      </div>
      <p className={sourceMode ? 'mixer-warning' : 'panel-footnote'}>
        {sourceMode
          ? '当前听原音频；这里的 M / S 和推子仅控制谱曲。'
          : 'M 静音　·　S 独奏'}
      </p>
    </section>
  );
}
