import { useEffect, useMemo, useRef, useState } from 'react';
import { jsonResponse } from '../lib/api';
import {
  listeningKey,
  mergeListening,
  type ListeningChange,
  type ListeningMark,
  type ListeningPoint,
} from '../lib/listeningMarks';
import type { ScoreProject } from '../lib/types';

type Copy = { version: 1; score: string; changes: ListeningChange[] };
type State = 'opening' | 'ready' | 'writing' | 'saved' | 'browser' | 'temporary';

function checked(copy: Copy, key: string) {
  if (
    !copy ||
    copy.version !== 1 ||
    copy.score !== key ||
    !Array.isArray(copy.changes) ||
    !copy.changes.every(
      (e) =>
        e &&
        typeof e.id === 'string' &&
        Number.isSafeInteger(e.updated) &&
        (e.point === null ||
          (Number.isFinite(e.point?.beat) &&
            Array.isArray(e.point.partIds) &&
            typeof e.point.memo === 'string' &&
            typeof e.point.section === 'string')),
    )
  )
    throw new Error('听评记录无效');
  return copy.changes;
}

export function useListeningLog(project: ScoreProject, pack?: string) {
  const [state, setState] = useState<State>('opening');
  const [score, setScore] = useState('');
  const [events, setEvents] = useState<ListeningChange[]>([]);
  const marks = useMemo(() => events.filter((e): e is ListeningMark => !!e.point), [events]);
  const actions = useRef<{ change: (e: ListeningChange) => void; sync: () => void }>(undefined);
  useEffect(() => {
    let active = true;
    let key = '',
      local = '',
      endpoint = '';
    let current: ListeningChange[] = [];
    let known = new Map<string, number>();
    const inFlight = new Set<string>();
    let cached = false,
      offline = false;
    function status() {
      if (!active) return;
      const pending = current.some((e) => (known.get(e.id) ?? 0) < e.updated);
      setState(
        inFlight.size
          ? 'writing'
          : offline || pending
            ? cached
              ? 'browser'
              : 'temporary'
            : current.length
              ? 'saved'
              : 'ready',
      );
    }
    function localChanges() {
      const value = localStorage.getItem(local);
      return value ? checked(JSON.parse(value), key) : [];
    }
    function merge(incoming: ListeningChange[]) {
      if (!active) return;
      current = mergeListening(current, incoming);
      try {
        current = mergeListening(current, localChanges());
        localStorage.setItem(local, JSON.stringify({ version: 1, score: key, changes: current }));
        cached = true;
      } catch {
        cached = false;
      }
      setEvents(current);
    }
    async function post(entry: ListeningChange) {
      const tag = entry.id + ':' + entry.updated;
      if (inFlight.has(tag) || !key) return;
      inFlight.add(tag);
      status();
      try {
        const result = await jsonResponse<ListeningChange>(
          await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry),
            keepalive: true,
            signal: AbortSignal.timeout(5000),
          }),
        );
        if (result.id !== entry.id || !(result.updated >= entry.updated)) throw new Error('听评未写入');
        known.set(entry.id, Math.max(known.get(entry.id) ?? 0, result.updated));
        if (result.updated > entry.updated || (!result.point && entry.point)) merge([result]);
        offline = false;
      } catch {
        offline = true;
      } finally {
        inFlight.delete(tag);
        status();
      }
    }
    async function sync() {
      if (!key || !active) return;
      try {
        const copy = await jsonResponse<Copy>(
          await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(5000) }),
        );
        if (!active) return;
        const server = checked(copy, key);
        known = new Map(server.map((e) => [e.id, e.updated]));
        offline = false;
        if (server.length || current.length) merge(server);
        for (const event of current) {
          if ((known.get(event.id) ?? 0) < event.updated) await post(event);
          if (!active || offline) break;
        }
      } catch {
        offline = true;
      }
      status();
    }
    function onStorage(e: StorageEvent) {
      if (e.key !== local || !e.newValue) return;
      try {
        current = mergeListening(current, checked(JSON.parse(e.newValue), key));
        setEvents(current);
      } catch {
        /* A broken tab cannot clear this tab. */
      }
    }
    actions.current = {
      change: (entry) => {
        if (key) {
          merge([entry]); // Persist synchronously, including a last press before navigation.
          void post(entry);
        } else {
          current = mergeListening(current, [entry]);
          setEvents(current);
        }
      },
      sync,
    };
    void listeningKey(project, pack)
      .then((value) => {
        if (!active) return;
        key = value;
        setScore(key);
        local = 'coro.listening.v1.' + key;
        endpoint = '/api/listening/' + key;
        merge([]);
        window.addEventListener('online', sync);
        window.addEventListener('storage', onStorage);
        void sync();
      })
      .catch(() => {
        if (active) setState('temporary');
      });
    return () => {
      active = false;
      actions.current = undefined;
      window.removeEventListener('online', sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [project, pack]);

  const add = (point: ListeningPoint) => {
    const now = Date.now();
    const entry = { id: crypto.randomUUID(), created: now, updated: now, point };
    actions.current?.change(entry);
    return entry;
  };
  const revise = (mark: ListeningChange, point: ListeningPoint | null) => {
    const entry = { ...mark, updated: Math.max(mark.updated + 1, Date.now()), point };
    actions.current?.change(entry);
    return entry;
  };
  return { state, score, marks, add, revise, retry: () => actions.current?.sync() };
}
