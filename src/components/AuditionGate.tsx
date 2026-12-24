import { useCallback, useEffect, useState } from 'react';
import App from '../App';
import WorkspaceGate from './WorkspaceGate';
import { loadAudition, parseAuditionLink, type LoadedAudition } from '../lib/auditionLink';
import type { WorkspaceState } from '../lib/storage';
import './audition.css';

export default function AuditionGate() {
  const [entry] = useState(() => {
    try {
      return { request: parseAuditionLink(location.search) };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : '试听链接无效。' };
    }
  });
  const [loaded, setLoaded] = useState<LoadedAudition>();
  const [error, setError] = useState(entry.error);
  const [exited, setExited] = useState(false);
  const [nextWorkspace, setNextWorkspace] = useState<WorkspaceState>();
  const exit = useCallback((next?: WorkspaceState) => {
    const url = new URL(location.href);
    for (const param of ['audition', 'sha256', 'doc','voices','review','at','origin']) url.searchParams.delete(param);
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    setNextWorkspace(next);
    setExited(true);
  }, []);

  useEffect(() => {
    if (!entry.request || exited) return;
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void loadAudition(entry.request, controller.signal)
      .then((audition) => {
        if (controller.signal.aborted) audition.release();
        else {
          release = audition.release;
          setLoaded(audition);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : '打开试听工程失败。');
      });
    return () => {
      controller.abort();
      release?.();
    };
  }, [entry, exited]);

  if (exited || (!entry.request && !entry.error))
    return <WorkspaceGate key="workbench" initialWorkspace={nextWorkspace} />;
  if (loaded) return <App key="audition" audition={{ ...loaded, exit }} />;
  return (
    <main className="audition-opening">
      <h1>{error ? '未打开试听工程' : '正在打开试听工程'}</h1>
      {error ? <p role="alert">{error}</p> : <p role="status">正在校验 {entry.request?.filename}</p>}
      <button className="secondary-button" onClick={() => exit()}>
        回到工程
      </button>
    </main>
  );
}
