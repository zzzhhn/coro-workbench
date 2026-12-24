import { AUDITION_MAX_BYTES, AUDITION_PATH, auditionFilename } from './auditionPath';
import { assetDigest, importProjectBundle, resolveLocalAsset } from './projectBundle';
import type { WorkspaceState } from './storage';
import type { ScoreProject } from './types';
import { checkedBranchScores, checkedDuetReview } from './branchScoreReview';

export interface AuditionRequest {
  filename: string;
  sha256: string;
  document: WorkspaceState['active'];
  voiceRange?: [number,number];
  review?: { at: number; origin?: number; through?: number };
}

export interface LoadedAudition {
  request: AuditionRequest;
  workspace: WorkspaceState;
  release: () => void;
}

export function parseAuditionLink(search: string): AuditionRequest | undefined {
  const query = new URLSearchParams(search);
  if (!query.has('audition')) return undefined;
  const names = query.getAll('audition');
  const hashes = query.getAll('sha256');
  const documents = query.getAll('doc');
  const filename = names.length === 1 ? auditionFilename(names[0]) : undefined;
  const sha256 = hashes.length === 1 ? hashes[0].toLowerCase() : '';
  const document = documents.length ? documents[0] : 'arrangement';
  if (
    !filename ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    documents.length > 1 ||
    (document !== 'source' && document !== 'arrangement')
  ) {
    throw new Error('试听链接需要本地便携工程、完整的 SHA‑256 和有效的乐谱版本。');
  }
  const focus=query.getAll('voices');
  if (query.has('review')) {
    const at = query.get('at') ?? '0';
    const origin = query.get('origin');
    const through = query.get('through');
    const measure = /^[1-9][0-9]{0,3}$/;
    if (document !== 'arrangement' || focus.length || query.get('review') !== '1' ||
        ['review','at','origin','through'].some(name => query.getAll(name).length > 1) ||
        !/^[0-9]{1,6}(?:[.][0-9]{1,9})?$/.test(at) || (origin !== null && !measure.test(origin)) ||
        (through !== null && (!origin || !measure.test(through) || Number(through) < Number(origin))))
      throw new Error('请使用有效的听评谱和起始拍。');
    return { filename, sha256, document, review: {
      at: Number(at), origin: origin ? Number(origin) : undefined, through: through ? Number(through) : undefined,
    } };
  }
  if (!focus.length) return { filename, sha256, document };
  const match=/^([1-9]\d{0,3})-([1-9]\d{0,3})$/.exec(focus[0]);
  const first=Number(match?.[1]), last=Number(match?.[2]);
  if (focus.length!==1 || document!=='source' || !match || first>last || last>2048 || last-first>=4)
    throw new Error('分轨试听链接需要原曲总谱中连续的 1–4 小节。');
  return { filename, sha256, document, voiceRange:[first,last] };
}

export async function readAuditionBytes(
  request: Pick<AuditionRequest, 'filename' | 'sha256'>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!auditionFilename(AUDITION_PATH + request.filename)) throw new Error('无效的本机工程文件名。');
  const path = AUDITION_PATH + encodeURIComponent(request.filename);
  let response: Response;
  try {
    response = await fetch(path, {
      signal,
      redirect: 'error',
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('无法读取这份本地试听工程。');
  }
  if (!response.ok) throw new Error('找不到这份本地试听工程。');
  if (Number(response.headers.get('content-length')) > AUDITION_MAX_BYTES)
    throw new Error('试听工程超过 300 MB。');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > AUDITION_MAX_BYTES) throw new Error('试听工程超过 300 MB。');
  if ((await assetDigest(bytes)) !== request.sha256)
    throw new Error('文件的 SHA‑256 与试听链接不一致，已停止打开。');
  signal.throwIfAborted();
  return bytes;
}

export async function loadAudition(request: AuditionRequest, signal: AbortSignal): Promise<LoadedAudition> {
  const bytes = await readAuditionBytes(request, signal);
  // These are already the checked archive bytes. WebKit can fail a second, redundant File read on large packs.
  const workspace = await importProjectBundle(bytes, {
    document: request.document,
    assetNamespace: request.sha256,
  });
  if (request.voiceRange && ((!checkedBranchScores(workspace.source) && !checkedDuetReview(workspace.source)) || request.voiceRange[1]>workspace.source.measures))
    throw new Error('这份试听工程没有链接指定的分轨谱或小节。未打开其他段落。');
  const urls = new Map<string, string>();
  if (request.review) {
    const p = workspace.arrangement;
    if (!p || request.review.at >= p.measures * p.timeSignature[0] * 4 / p.timeSignature[1] ||
        (request.review.through ?? request.review.origin ?? 0) > workspace.source.measures)
      throw new Error('听评位置超出了这份编配。');
  }
  const release = () => {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
  };
  const hydrate = async (value: string) => {
    const existing = urls.get(value);
    if (existing) return existing;
    const url = await resolveLocalAsset(value);
    urls.set(value, url);
    signal.throwIfAborted();
    return url;
  };
  const prepare = async (score: ScoreProject): Promise<ScoreProject> => {
    // Use independent project IDs even when a user explicitly saves a copy in the library.
    const prepared = { ...score, id: crypto.randomUUID() };
    if (score.originalAudio)
      prepared.originalAudio = { ...score.originalAudio, url: await hydrate(score.originalAudio.url) };
    if (score.source.pages) {
      const pages = [];
      for (const url of score.source.pages) pages.push(await hydrate(url));
      prepared.source = { ...score.source, pages };
    }
    const parts = [];
    for (const part of score.parts)
      parts.push(part.stemUrl ? { ...part, stemUrl: await hydrate(part.stemUrl) } : part);
    if (prepared.source.analysis?.quality) {
      const quality = { ...prepared.source.analysis.quality };
      for (const key of ['leadAudioUrl', 'backingAudioUrl'] as const) {
        const url = quality[key];
        if (typeof url === 'string' && url.startsWith('local:')) quality[key] = await hydrate(url);
      }
      prepared.source = {
        ...prepared.source,
        analysis: { ...prepared.source.analysis, quality },
      };
    }
    return { ...prepared, parts };
  };
  try {
    const source = await prepare(workspace.source);
    const arrangement = workspace.arrangement ? await prepare(workspace.arrangement) : undefined;
    const comparison = workspace.comparison ? await prepare(workspace.comparison) : undefined;
    signal.throwIfAborted();
    return { request, workspace: { ...workspace, source, arrangement, comparison }, release };
  } catch (cause) {
    release();
    throw cause;
  }
}
