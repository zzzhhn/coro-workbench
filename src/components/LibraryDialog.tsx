import { useEffect, useState } from 'react';
import { ArrowRight, ClockCounterClockwise, Trash } from '@phosphor-icons/react';
import Modal from './Modal';
import LocalResults from './LocalResults';
import {
  archiveWorkspace,
  deleteLibraryEntry,
  readLibrary,
  workspaceFingerprint,
  type LibraryEntry,
} from '../lib/library';
import type { WorkspaceState } from '../lib/storage';
import type { ScoreProject } from '../lib/types';
import './workflows.css';

const filters = [
  ['recent', '最近打开'],
  ['all', '全部工程'],
  ['versions', '命名版本'],
  ['results', '转谱结果'],
] as const;

// A persistent identifier makes a project easy to recognise even after a rename.
function ProjectSleeve({ id }: { id: string }) {
  let seed = 0;
  for (const char of id) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  const inks = ['#133f40', '#cd4825', '#f0b444', '#79a79d'];
  const [ground, motif, spot] = Array.from({ length: 3 }, (_, i) => inks[(seed + i) % inks.length]);
  return <svg className="project-sleeve" aria-hidden="true" viewBox="0 0 48 48">
    <rect width="48" height="48" fill={ground} />
    <g transform={`rotate(${(seed % 8) * 45} 24 24)`}>
      <circle cx="16" cy="32" r="21" fill={motif} />
      <circle cx="31" cy="16" r="10" fill={spot} />
      {[0, 1, 2, 3, 4].map(line =>
        <circle key={line} cx="16" cy="32" r={6 + line * 3} fill="none" stroke="#fff4da" strokeWidth=".8" />
      )}
    </g>
  </svg>;
}

function ReviewTag({ project, onChange }: { project: ScoreProject; onChange?: (pending: boolean) => void }) {
  const pending = project.source.reviewPending ?? ['omr', 'audio'].includes(project.source.kind);
  if (!onChange) return pending ? <em className="library-review-tag">待校对</em> : null;
  return <button type="button" className={`library-review-tag${pending ? '' : ' cleared'}`}
    aria-label="待校对" aria-pressed={pending} title={pending ? '移除待校对标签' : '添加待校对标签'}
    onClick={() => onChange(!pending)}>{pending ? '待校对' : '标记待校对'}</button>;
}

export default function LibraryDialog({
  workspace,
  onClose,
  onOpen,
  onImport,
  onNew,
  onDemo,
  onExport,
  onChooseImport,
  onReviewChange,
}: {
  workspace: WorkspaceState;
  onClose: () => void;
  onOpen: (workspace: WorkspaceState) => Promise<boolean>;
  onImport: (project: ScoreProject) => Promise<boolean>;
  onNew: () => Promise<boolean>;
  onDemo: () => Promise<boolean>;
  onExport: () => void;
  onChooseImport: () => void;
  onReviewChange?: (pending: boolean) => void;
}) {
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [filter, setFilter] = useState<(typeof filters)[number][0]>('recent');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [operation, setOperation] = useState('正在读取工程库…');
  const [unavailable, setUnavailable] = useState(false);
  const [naming, setNaming] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [exportState, setExportState] = useState('正在核对备份…');
  const busy = Boolean(operation);
  const act = async (message: string, action: () => Promise<void>) => {
    setOperation(message);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '工程库操作失败。');
    } finally {
      setOperation('');
    }
  };
  const load = () =>
    act('正在读取工程库…', async () => {
      try {
        const next = await readLibrary();
        setEntries(next);
        setUnavailable(false);
        const receipt = next.find((entry) => entry.id === `project:${workspace.source.id}`)?.exportReceipt;
        if (receipt) {
          try {
            const matches = receipt.fingerprint === (await workspaceFingerprint(workspace));
            setExportState(
              `${matches ? '当前版本已生成便携工程' : '生成便携工程后有修改'} · ${new Date(receipt.createdAt).toLocaleString('zh-CN')}`,
            );
          } catch {
            setExportState('暂时无法核对便携工程与当前修改');
          }
        } else setExportState('尚未生成便携工程');
      } catch (cause) {
        setUnavailable(true);
        setExportState('暂时无法核对备份');
        throw cause;
      }
    });
  useEffect(() => {
    void load();
  }, []);

  const switchTo = (action: () => Promise<boolean>) =>
    act('正在保存当前工程并切换…', async () => {
      if (!(await action())) throw new Error('当前工程未能切换。请检查本机保存状态后重试。');
    });
  const projects = entries.filter(
    (entry) => entry.kind === 'project' && entry.workspace.source.id !== workspace.source.id,
  );
  const shown =
    filter === 'versions'
      ? entries.filter((entry) => entry.kind === 'version')
      : filter === 'recent'
        ? projects.slice(0, 12)
        : projects;
  const content = (
    <>
      <div className="library-item current-project">
        <ProjectSleeve id={workspace.source.id} />
        <div>
          <strong>{workspace.source.title}<ReviewTag project={workspace.source} onChange={onReviewChange} /></strong>
          <span>当前工程 · {exportState}</span>
        </div>
        <button className="secondary-button" onClick={onExport} disabled={busy}>
          导出备份
        </button>
      </div>
      <p className="subtle-note">
        工程保存在此浏览器，清除网站数据会移除本地工程。便携工程可在另一台电脑打开。
      </p>
      <div className="library-filters" role="group" aria-label="工程库范围">
        {filters.map(([value, label]) => (
          <button
            key={value}
            className="secondary-button"
            aria-pressed={filter === value}
            disabled={busy}
            onClick={() => {
              setFilter(value);
              setDeleting(undefined);
              setNotice('');
            }}
          >
            {value === 'all' ? `${label}（${projects.length + 1}）` : label}
          </button>
        ))}
      </div>
      {(operation || notice) && (
        <p className="workflow-status" role="status">
          {operation || notice}
        </p>
      )}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {unavailable && !busy && (
        <button className="text-button" onClick={() => void load()}>
          重新读取工程库
        </button>
      )}
      {filter === 'results' ? (
        <div inert={busy}>
          <LocalResults
            currentId={workspace.source.id}
            onOpen={async (project) => {
              const opened = await onImport(project);
              if (!opened) throw new Error('当前工程未能切换。请检查本机保存状态后重试。');
              return opened;
            }}
          />
        </div>
      ) : (
        <div className="library-list library-scroll">
          {!busy && !unavailable && !shown.length && (
            <p className="subtle-note">
              {filter === 'versions'
                ? '还没有命名版本。保存版本后，可以单独打开一份副本。'
                : '打开或导入其他工程后，就能从这里切换回来。'}
            </p>
          )}
          {shown.map((entry) => (
            <div key={entry.id} className="library-record">
              <button
                className="library-item"
                disabled={busy}
                onClick={() =>
                  void switchTo(() => {
                    const next = structuredClone(entry.workspace);
                    if (entry.kind === 'version') {
                      next.source.id = crypto.randomUUID();
                      next.source.title += ` · ${entry.name}`;
                      if (next.arrangement) next.arrangement.id = crypto.randomUUID();
                      if (next.comparison) next.comparison.id = crypto.randomUUID();
                    }
                    return onOpen(next);
                  })
                }
              >
                {entry.kind === 'version' ? <ClockCounterClockwise size={20} /> : <ProjectSleeve id={entry.workspace.source.id} />}
                <div>
                  <strong>{entry.name ?? entry.workspace.source.title}<ReviewTag project={entry.workspace.source} /></strong>
                  <span>
                    {entry.kind === 'version' ? `${entry.workspace.source.title} · 打开为副本 · ` : ''}
                    {new Date(entry.workspace.savedAt).toLocaleString('zh-CN')}
                  </span>
                </div>
                <ArrowRight size={17} />
              </button>
              <button
                className="icon-button"
                aria-label={`删除${entry.name ?? entry.workspace.source.title}`}
                disabled={busy}
                onClick={() => setDeleting(entry.id)}
              >
                <Trash size={18} />
              </button>
              {deleting === entry.id && (
                <div className="library-delete-confirm">
                  <span>删除这条保存记录？音频素材会保留。</span>
                  <button className="secondary-button" disabled={busy} onClick={() => setDeleting(undefined)}>
                    保留
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() =>
                      void act('正在删除保存记录…', async () => {
                        await deleteLibraryEntry(entry.id);
                        setEntries((previous) => previous.filter((item) => item.id !== entry.id));
                        setDeleting(undefined);
                        setNotice('已删除保存记录。');
                      })
                    }
                  >
                    确认删除
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {naming ? (
        <form
          className="library-version-form"
          onSubmit={(event) => {
            event.preventDefault();
            const versionName = name.trim();
            if (!busy && versionName)
              void act('正在保存命名版本…', async () => {
                const saved = await archiveWorkspace(
                  { ...workspace, savedAt: new Date().toISOString() },
                  versionName,
                );
                setEntries((previous) => [saved, ...previous]);
                setName('');
                setNaming(false);
                setFilter('versions');
                setNotice(`已保存「${versionName}」`);
              });
          }}
        >
          <input
            aria-label="版本名称"
            placeholder="例如：周六排练前"
            value={name}
            maxLength={80}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
          />
          <button type="button" className="text-button" disabled={busy} onClick={() => setNaming(false)}>
            取消
          </button>
          <button className="secondary-button" disabled={busy || !name.trim()}>
            保存命名版本
          </button>
        </form>
      ) : (
        <button className="text-button" disabled={busy} onClick={() => setNaming(true)}>
          保存一个版本
        </button>
      )}
      <div className="modal-actions">
        <button className="secondary-button" onClick={() => void switchTo(onNew)} disabled={busy}>
          新建空白谱
        </button>
        <button className="secondary-button" onClick={() => void switchTo(onDemo)} disabled={busy}>
          打开原创示例
        </button>
        <button className="primary-button" onClick={onChooseImport} disabled={busy}>
          导入音乐
        </button>
      </div>
    </>
  );
  return (
    <Modal
      title="工程库"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="workflow workflow-library">{content}</div>
    </Modal>
  );
}
