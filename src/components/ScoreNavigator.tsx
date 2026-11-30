import { memo, useMemo, useRef, useState, type CSSProperties } from 'react';
import { beatsPerBar } from '../lib/music';
import type { ScoreProject } from '../lib/types';

// Keep the miniature bounded even when a large ensemble plays in unison.
const columns = 192;
const rows = 18;
function pianoRoll(project: ScoreProject) {
  const lanes = [new Uint8Array(columns * rows), new Uint8Array(columns * rows)];
  const length = project.measures * beatsPerBar(project);
  for (const part of project.parts) {
    const lane = lanes[part.role === 'lead' ? 1 : 0];
    for (const note of part.notes) {
      if (note.midi === null || note.velocity <= 0) continue;
      const row = Math.max(0, Math.min(rows - 1, Math.floor((90 - note.midi) / 3)));
      const start = Math.max(0, Math.min(columns - 1, Math.floor(note.start * columns / length)));
      const end = Math.min(columns, Math.max(start + 1, Math.ceil((note.start + note.duration) * columns / length)));
      lane.fill(1, row * columns + start, row * columns + end);
    }
  }
  return lanes.map(lane => {
    const segments: string[] = [];
    for (let row = 0; row < rows; row++) {
      for (let x = 0; x < columns;) {
        if (!lane[row * columns + x]) { x++; continue; }
        const start = x++;
        while (x < columns && lane[row * columns + x]) x++;
        segments.push(`M${start} ${row + 0.5}H${x}`);
      }
    }
    return segments.join('');
  });
}

const ScoreMiniature = memo(function ScoreMiniature({project}: {project: ScoreProject}) {
  const paths = useMemo(() => pianoRoll(project), [project]);
  return <svg viewBox={`0 0 ${columns} ${rows}`} preserveAspectRatio="none" aria-hidden="true">
    {paths.map((d, index) => <path key={index} d={d} fill="none" stroke="currentColor" />)}
  </svg>;
});

export default function ScoreNavigator({project, bar, onSeek}: {
  project: ScoreProject; bar: number; onSeek: (bar: number) => void;
}) {
  const [preview, setPreview] = useState<number>();
  const dragging = useRef(false);
  const position = preview ?? Math.max(1, bar);
  return <label className="score-navigator">
    <span className="navigator-caption"><span>全曲定位</span><span>{position} / {project.measures}</span></span>
    <span className="navigator-map" style={{'--at': `${100 * (position - 1) / Math.max(1, project.measures - 1)}%` } as CSSProperties}>
      <ScoreMiniature project={project} />
      <i aria-hidden="true" />
    </span>
    <input type="range" aria-label="全曲定位" aria-valuetext={`第 ${position} 小节，共 ${project.measures} 小节`}
      min={1} max={project.measures} value={position} disabled={project.measures < 2}
      onPointerDown={() => {
        // The native range thumb handles pointer capture throughout the drag.
        dragging.current = true;
      }}
      onChange={e => { const next = e.currentTarget.valueAsNumber; if (dragging.current) setPreview(next); else onSeek(next); }}
      onPointerUp={e => { if (dragging.current) onSeek(e.currentTarget.valueAsNumber); dragging.current = false; setPreview(undefined); }}
      onLostPointerCapture={() => { dragging.current = false; setPreview(undefined); }}
      onKeyDown={e => { if (e.key === 'Escape') { dragging.current = false; setPreview(undefined); } }}
    />
  </label>;
}
