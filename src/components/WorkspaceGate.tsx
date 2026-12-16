import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, MusicNotes, UploadSimple } from '@phosphor-icons/react';
import App from '../App';
import { createBlankProject, createDemoProject } from '../lib/demo';
import { preserveImportCollision } from '../lib/library';
import { downloadFile, inspectWorkspace, replaceUnreadableWorkspace, saveWorkspace, type WorkspaceState } from '../lib/storage';
import type { ScoreProject } from '../lib/types';
import ImportDialog, { PENDING_ANALYSIS_KEY } from './ImportDialog';
import './workspace-entry.css';

function downloadCache(raw: string) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  downloadFile(raw, `Coro-原始缓存-${stamp}.txt`, 'text/plain;charset=utf-8');
}

function pendingAnalysis() {
  try {
    return /^(?:omr:)?[a-f0-9]{32}$/.test(localStorage.getItem(PENDING_ANALYSIS_KEY) ?? '');
  } catch {
    return false;
  }
}

function EmptyWorkspace() {
  const [workspace, setWorkspace] = useState<WorkspaceState>();
  const [importing, setImporting] = useState(pendingAnalysis);
  const [demoBusy, setDemoBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const importButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (workspace) return;
    document.title = 'Coro 合声';
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'o') return;
      event.preventDefault();
      if (importing || demoBusy) return;
      importButton.current?.focus();
      setFailure('');
      setImporting(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workspace, importing, demoBusy]);

  const openWorkspace = async (next: WorkspaceState) => {
    await preserveImportCollision(next);
    // Preserve any workspace saved by another tab while the import was in progress.
    if (inspectWorkspace().kind !== 'empty') throw new Error('本机工程已变化，请刷新页面后重试。');
    saveWorkspace(next);
    setWorkspace(next);
    return true;
  };
  const openProject = (source: ScoreProject) => openWorkspace({
    source,
    active: 'source',
    savedAt: new Date().toISOString(),
  });
  const openDemo = async () => {
    setImporting(false);
    setFailure('');
    setDemoBusy(true);
    try {
      await openProject(createDemoProject());
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : '未能打开示例，请重试。');
    } finally {
      setDemoBusy(false);
    }
  };

  if (workspace) return <App initialWorkspace={workspace} resumePendingImport={false} />;

  return (
    <>
      <main className="workspace-entry" aria-labelledby="workspace-entry-title">
        <div className="entry-album" aria-hidden="true">
          <div className="entry-vinyl" />
          <div className="entry-sleeve">
            <img src="/coro-choir.webp" width="1254" height="1254" alt="" fetchPriority="high" />
          </div>
        </div>
        <section className="workspace-entry-content">
          <h1 id="workspace-entry-title">
            <span className="brand-word">coro<span className="brand-chinese">合声</span></span>
          </h1>
          <p className="entry-subtitle">阿卡贝拉编配工作台</p>
          <div className="workspace-entry-actions">
            <button
              className="primary-button"
              type="button"
              ref={importButton}
              disabled={demoBusy}
              aria-keyshortcuts="Meta+O Control+O"
              onClick={() => {
                setFailure('');
                setImporting(true);
              }}
            >
              <UploadSimple size={19} aria-hidden="true" />
              导入乐谱或音频
              <kbd aria-hidden="true">{/Mac/.test(navigator.platform) ? '⌘ O' : 'Ctrl O'}</kbd>
            </button>
            <button className="secondary-button" type="button" disabled={demoBusy} onClick={() => void openDemo()}>
              <MusicNotes size={19} aria-hidden="true" />
              {demoBusy ? '正在打开…' : '打开示例'}
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          </div>
          <p className="entry-formats">支持 MusicXML、MIDI、PDF、音频及 .coro 工程</p>
          {pendingAnalysis() && (
            <button className="text-button workspace-entry-resume" type="button" disabled={demoBusy}
              onClick={() => setImporting(true)}>
              查看导入进度
            </button>
          )}
          {failure && <p className="error-message" role="alert">{failure}</p>}
        </section>
      </main>
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImport={openProject}
          onWorkspace={openWorkspace}
          onDemo={() => void openDemo()}
        />
      )}
    </>
  );
}

export default function WorkspaceGate({ initialWorkspace }: { initialWorkspace?: WorkspaceState }) {
  const [result, setResult] = useState(inspectWorkspace);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  if (result.kind === 'ready') return <App initialWorkspace={initialWorkspace ?? result.workspace} />;
  if (result.kind === 'empty') return initialWorkspace
    ? <App initialWorkspace={initialWorkspace} />
    : <EmptyWorkspace />;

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
