import { useState } from 'react';
import App from '../App';
import { createBlankProject } from '../lib/demo';
import { downloadFile, inspectWorkspace, replaceUnreadableWorkspace, type WorkspaceState } from '../lib/storage';

function downloadCache(raw: string) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  downloadFile(raw, `Coro-原始缓存-${stamp}.txt`, 'text/plain;charset=utf-8');
}

export default function WorkspaceGate({ initialWorkspace }: { initialWorkspace?: WorkspaceState }) {
  const [result, setResult] = useState(inspectWorkspace);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  if (result.kind === 'ready' || result.kind === 'empty')
    return <App initialWorkspace={initialWorkspace ?? (result.kind === 'ready' ? result.workspace : undefined)} />;

  const retry = () => {
    setFailure('');
    setResult(inspectWorkspace());
  };
  const openAnother = async (raw: string) => {
    const next: WorkspaceState = initialWorkspace ?? {
      source: createBlankProject(), active: 'source', savedAt: new Date().toISOString(),
    };
    setBusy(true);
    setFailure('');
    try {
      downloadCache(raw);
      const saved = await replaceUnreadableWorkspace(raw, next);
      setResult({ kind: 'ready', workspace: next, raw: saved });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : '未能保存原缓存。请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="workspace-recovery" aria-labelledby="recovery-title">
      <h1 id="recovery-title">{result.kind === 'unreadable' ? '无法打开已保存的工程' : '无法读取本机存储'}</h1>
      <p role="alert">
        {result.kind === 'unreadable'
          ? '这份工程的缓存可能已损坏，或需要其他版本的 Coro。原始缓存仍留在本机。'
          : '浏览器未允许 Coro 读取本机工程。请检查当前浏览器的存储设置，再重新读取。'}
      </p>
      {result.kind === 'unreadable' && (
        <p>可以下载原始缓存以便恢复。选择打开另一份工程时，Coro 会下载原缓存，并在本机存储中保留备份。</p>
      )}
      {failure && <p className="error-message" role="alert">{failure}</p>}
      <div className="workspace-recovery-actions">
        <button className="secondary-button" disabled={busy} onClick={retry}>重新读取缓存</button>
        {result.kind === 'unreadable' && (
          <>
            <button className="secondary-button" disabled={busy} onClick={() => downloadCache(result.raw)}>下载原始缓存</button>
            <button className="primary-button" disabled={busy} aria-busy={busy} onClick={() => void openAnother(result.raw)}>
              {busy ? '正在备份缓存…' : initialWorkspace ? '备份缓存并打开所选工程' : '备份缓存并新建空白乐谱'}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
