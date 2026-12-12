import { FieldSelect } from './rehearsal/GlideSelect';
import { useState } from 'react';
import type { ArrangementFeedback, MeasureLock, ScoreProject } from '../lib/types';
import { feedbackLabels } from '../lib/arrangementFeedback';
import Modal from './Modal';

export default function AdjustArrangementDialog({
  current,
  range,
  onClose,
  onApply,
}: {
  current: ScoreProject;
  range?: MeasureLock;
  onClose: () => void;
  onApply: (change: ArrangementFeedback) => void;
}) {
  const [first, setFirst] = useState(String(range?.first ?? 1));
  const [last, setLast] = useState(String(range?.last ?? current.measures));
  const [partId, setPart] = useState('');
  const [kind, setKind] = useState<ArrangementFeedback['kind']>();
  const [error, setError] = useState('');
  const targets = current.parts.filter((p) => p.role === 'harmony' || p.role === 'bass');
  const locked = current.arrangement?.locks ?? [];
  return (
    <Modal title="调整编配" onClose={onClose}>
      <div className="workflow adjust-choir">
        <div className="choir-adjust-scope">
          <label>
            从第
            <input
              aria-label="调整起始小节"
              type="number"
              value={first}
              min={1}
              max={current.measures}
              onChange={(e) => setFirst(e.target.value)}
            />
          </label>
          <label>
            至
            <input
              aria-label="调整结束小节"
              type="number"
              value={last}
              min={1}
              max={current.measures}
              onChange={(e) => setLast(e.target.value)}
            />
            小节
          </label>
          <FieldSelect aria-label="调整声部" value={partId} onChange={(e) => setPart(e.target.value)}>
            <option value="">伴唱合声</option>
            {targets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </FieldSelect>
        </div>
        <fieldset className="choir-feedback">
          <legend>哪里需要改？</legend>
          {(Object.keys(feedbackLabels) as ArrangementFeedback['kind'][]).map((k) => (
            <label key={k}>
              <input
                type="radio"
                name="feedback"
                checked={kind === k}
                onChange={() => {
                  setKind(k);
                  setError('');
                }}
              />
              {feedbackLabels[k]}
            </label>
          ))}
        </fieldset>
        <p className="workflow-status">
          保留主唱、VP、选段外的音符{locked.length ? '和已锁定的小节' : ''}。生成后可切回原版。
        </p>
        {error && (
          <p role="alert" className="workflow-status arrange-preview-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            取消
          </button>
          <button
            className="primary-button"
            disabled={!kind}
            onClick={() => {
              if (!kind) return;
              try {
                onApply({ kind, first: Number(first), last: Number(last), partId: partId || undefined });
              } catch (e) {
                setError(e instanceof Error ? e.message : '请检查选段。');
              }
            }}
          >
            生成对照版
          </button>
        </div>
      </div>
    </Modal>
  );
}
