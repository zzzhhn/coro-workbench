import { useState } from 'react';
import Modal from './Modal';
import type { SymbolTool } from '../lib/symbolTools';

export function SymbolEntryDialog({
  tool,
  initial,
  onClose,
  onApply,
}: {
  tool: SymbolTool;
  initial: string;
  onClose: () => void;
  onApply: (value: string, frets?: number[]) => void;
}) {
  const [value, setValue] = useState(initial);
  const [shape, setShape] = useState('x 3 2 0 1 0');
  const [error, setError] = useState('');
  const meter = tool.group === 'time-signatures';
  const custom = tool.id === 'fretboard-custom';
  return (
    <Modal title={meter ? '设置全曲拍号' : tool.label} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const frets = shape
            .trim()
            .split(/\s+/)
            .map((s) => (s.toLowerCase() === 'x' ? -1 : /^\d+$/.test(s) ? Number(s) : NaN));
          if (custom && (frets.length !== 6 || frets.some((n) => !Number.isInteger(n) || n < -1 || n > 24))) {
            setError('请按低音弦到高音弦填写六个品位，空弦为 0，静音为 x。');
            return;
          }
          try {
            onApply(value.trim(), custom ? frets : undefined);
          } catch (cause) {
            setError((cause as Error).message);
          }
        }}
      >
        {meter ? (
          <p>
            {tool.notation === 'none'
              ? '隐藏全曲拍号，沿用当前的小节与播放拍点。'
              : `按 ${tool.label} 重新划分全曲小节，保留音符的起拍和时值。`}
          </p>
        ) : (
          <label className="symbol-dialog-field">
            {custom ? '和弦名称' : tool.label}
            <input
              autoFocus
              maxLength={custom ? 28 : 240}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required={custom}
            />
          </label>
        )}
        {custom && (
          <label className="symbol-dialog-field">
            六弦指法（低音到高音）
            <input value={shape} onChange={(e) => setShape(e.target.value)} />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary-button">
            {meter ? '应用到全曲' : '写入谱面'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
