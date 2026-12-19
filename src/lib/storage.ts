import type { ScoreProject } from './types';
import { validateProject } from './music';
import { decodeLocalState, encodeLocalState } from './localCodec';
import { databaseRequest } from './projectDatabase';

const KEY = 'coro.session.v1';
const DATABASE = 'coro-local-audio';
const STORE = 'audio';
const localAssetKeys = new Map<string, string>();
let lastKnownWorkspaceRaw: string | undefined;

export function registerLocalAssetUrl(url: string, key: string): void {
  localAssetKeys.set(url, key);
}

export interface WorkspaceState {
  source: ScoreProject;
  /** Audition default for this workspace, independent of the score's instruments. */
  backgroundTimbre?: import('./auditionTimbre').BackgroundTimbre;
  arrangement?: ScoreProject;
  comparison?: ScoreProject;
  active: 'source' | 'arrangement';
  savedAt: string;
}

export type WorkspaceRead =
  | { kind: 'empty' }
  | { kind: 'ready'; workspace: WorkspaceState; raw: string }
  | { kind: 'unreadable'; raw: string }
  | { kind: 'unavailable' };

export function safeProject(project: ScoreProject): ScoreProject {
  const next = structuredClone(project);
  if (next.originalAudio?.url.startsWith('blob:')) next.originalAudio.url = `local:${project.id}`;
  if (project.originalAudio && localAssetKeys.has(project.originalAudio.url))
    next.originalAudio!.url = `local:${localAssetKeys.get(project.originalAudio.url)}`;
  if (project.originalAudio?.fileUrl && localAssetKeys.has(project.originalAudio.fileUrl))
    next.originalAudio!.fileUrl = `local:${localAssetKeys.get(project.originalAudio.fileUrl)}`;
  for (const part of next.parts)
    if (part.stemUrl && localAssetKeys.has(part.stemUrl))
      part.stemUrl = `local:${localAssetKeys.get(part.stemUrl)}`;
  if (next.source.pages)
    next.source.pages = next.source.pages.map((url) =>
      localAssetKeys.has(url) ? `local:${localAssetKeys.get(url)}` : url,
    );
  const quality = next.source.analysis?.quality;
  if (quality) {
    for (const key of ['leadAudioUrl', 'backingAudioUrl'] as const) {
      const url = quality[key];
      if (typeof url === 'string' && localAssetKeys.has(url))
        quality[key] = `local:${localAssetKeys.get(url)}`;
    }
  }
  return next;
}

function writeWorkspace(state: WorkspaceState, expected: string | null): string {
  const raw = encodeLocalState({
    ...state,
    source: safeProject(state.source),
    arrangement: state.arrangement ? safeProject(state.arrangement) : undefined,
    comparison: state.comparison ? safeProject(state.comparison) : undefined,
  });
  if (localStorage.getItem(KEY) !== expected) throw new Error('本机缓存已变化，请重新读取。');
  localStorage.setItem(KEY, raw);
  lastKnownWorkspaceRaw = raw;
  return raw;
}

function decodeWorkspace(raw: string): WorkspaceState | undefined {
  try {
    const state = decodeLocalState(raw) as WorkspaceState | null;
    if (!state || typeof state !== 'object') return undefined;
    if (state.active !== 'source' && (state.active !== 'arrangement' || !state.arrangement)) return undefined;
    if (typeof state.savedAt !== 'string') return undefined;
    if (validateProject(state.source).length) return undefined;
    if (state.arrangement !== undefined && validateProject(state.arrangement).length) return undefined;
    if (state.comparison !== undefined && validateProject(state.comparison).length) return undefined;
    return state;
  } catch {
    return undefined;
  }
}

export function inspectWorkspace(): WorkspaceRead {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return { kind: 'unavailable' };
  }
  if (raw === null) return { kind: 'empty' };
  const workspace = decodeWorkspace(raw);
  if (!workspace) return { kind: 'unreadable', raw };
  lastKnownWorkspaceRaw = raw;
  return { kind: 'ready', workspace, raw };
}

export function readWorkspace(): WorkspaceState | undefined {
  const result = inspectWorkspace();
  return result.kind === 'ready' ? result.workspace : undefined;
}

export function saveWorkspace(state: WorkspaceState): void {
  const current = localStorage.getItem(KEY);
  // A different tab may replace the cache after this workbench starts.
  if (current !== null && current !== lastKnownWorkspaceRaw && !decodeWorkspace(current))
    throw new Error('无法读取当前缓存。请重新打开 Coro 以保留原始缓存。');
  writeWorkspace(state, current);
}

export async function replaceUnreadableWorkspace(raw: string, next: WorkspaceState): Promise<string> {
  if (localStorage.getItem(KEY) !== raw || decodeWorkspace(raw))
    throw new Error('本机缓存已变化，请重新读取。');
  const backup = { raw, createdAt: new Date().toISOString() };
  try {
    // Keep the exact string in the existing project database without copying any media blobs.
    await databaseRequest('meta', 'readwrite', (store) => store.add(backup, `workspace-recovery:${crypto.randomUUID()}`));
  } catch {
    throw new Error('未能在本机备份原始缓存，原缓存仍保留。');
  }
  return writeWorkspace(next, raw);
}

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('浏览器无法打开本地音频缓存。'));
  });
}

export async function saveLocalAudio(id: string, blob: Blob): Promise<void> {
  const db = await database();
  const write = (value: Blob | {bytes:ArrayBuffer; type:string}) => new Promise<void>((resolve,reject) => {
    const transaction=db.transaction(STORE,'readwrite');
    const req=transaction.objectStore(STORE).put(value,id);
    transaction.oncomplete=()=>resolve();
    // In WebKit the transaction's error can still be null when its request fails.
    transaction.onabort=()=>reject(req.error ?? transaction.error ?? new Error('本地音频缓存写入中断。'));
  });
  try {
    try { await write(blob); }
    catch (error) {
      // Certain WebKit storage containers cannot persist a Blob at all; keep the exact bytes and MIME instead.
      if (!(error instanceof DOMException) || !(error.name==='DataCloneError' ||
        (error.name==='UnknownError' && /Blob|File data/i.test(error.message)))) throw error;
      await write({bytes:await blob.arrayBuffer(),type:blob.type});
    }
  } finally {
    db.close();
  }
}

export async function getLocalAudio(id: string): Promise<Blob | undefined> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => {
        const item=request.result;
        resolve(item instanceof Blob ? item : item?.bytes instanceof ArrayBuffer ? new Blob([item.bytes],{type:item.type}) : undefined);
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export function downloadFile(
  content: string | Uint8Array | Blob,
  filename: string,
  type = 'application/octet-stream',
): void {
  const blob =
    content instanceof Blob
      ? content
      : new Blob([typeof content === 'string' ? content : Uint8Array.from(content)], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

export function serializeProject(project: ScoreProject): string {
  return JSON.stringify(safeProject(project), null, 2);
}

export function parseProject(content: string): ScoreProject {
  if (content.length > 30_000_000) throw new Error('工程文件过大，请使用小于 30 MB 的 .coro.json 文件。');
  const project = JSON.parse(content) as ScoreProject;
  if (project?.version !== 1 || !Array.isArray(project.parts) || !Array.isArray(project.chords))
    throw new Error('这不是有效的 Coro 工程文件。');
  const errors = validateProject(project);
  if (errors.length) throw new Error(`工程数据无法读取：${errors.slice(0, 3).join('；')}`);
  if (project.originalAudio && !/^(\/api\/audio\/|local:)/.test(project.originalAudio.url)) {
    delete project.originalAudio;
    project.source.warnings.push('外部音频链接未自动加载。请重新导入本地音频。');
  }
  if (
    project.originalAudio?.fileUrl &&
    !/^(?:\/api\/source\/[a-f0-9]{32}$|local:)/.test(project.originalAudio.fileUrl)
  ) {
    delete project.originalAudio.fileUrl;
    project.source.warnings.push('外部原文件链接已移除；保留本地播放音频。');
  }
  for (const part of project.parts)
    if (part.stemUrl && !/^(?:\/api\/audio\/|local:)/.test(part.stemUrl)) delete part.stemUrl;
  if (project.source.pages) {
    const before = project.source.pages.length;
    project.source.pages = project.source.pages.filter(
      (url) => /^\/api\/omr\/jobs\/[a-f0-9]{32}\/pages\/\d+$/.test(url) || url.startsWith('local:'),
    );
    // Review geometry is indexed by page; it cannot survive a dropped page.
    if (project.source.omrReview && project.source.pages.length !== before) {
      delete project.source.omrReview;
      project.source.warnings.push('部分原始谱页链接无效，已移除原图对照数据。');
    }
  }
  if (
    project.source.analysis?.rawProjectUrl &&
    !/^\/api\/projects\/[a-f0-9]{32}\/(?:raw|game-raw)$/.test(project.source.analysis.rawProjectUrl)
  )
    delete project.source.analysis.rawProjectUrl;
  if (project.source.analysis?.quality) {
    for (const key of ['leadAudioUrl', 'backingAudioUrl'] as const) {
      const value = project.source.analysis.quality[key];
      if (
        typeof value === 'string' &&
        !/^(?:\/api\/audio\/[a-f0-9]{32}\/stem-(?:lead|backing)\.wav$|local:)/.test(value)
      )
        delete project.source.analysis.quality[key];
    }
  }
  const duet=project.source.analysis?.anonymousDuetReview;
  if (duet) for (const side of ['x','y'] as const) {
    const track=duet[side];
    if (track && typeof track==='object' && track.audioUrl!==undefined &&
        (typeof track.audioUrl!=='string' || !/^local:bundle-[a-z0-9-]+$/i.test(track.audioUrl))) delete track.audioUrl;
  }
  return project;
}
