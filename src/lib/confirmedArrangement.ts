import { readAuditionBytes } from './auditionLink';
import { AUDITION_PATH, auditionFilename } from './auditionPath';
import type { BackgroundTimbre } from './auditionTimbre';
import { assetDigest, importProjectBundle } from './projectBundle';
import type { WorkspaceState } from './storage';

// A local pointer to a reviewed bundle. Nothing here selects a score by
// artist/title or infers that the last candidate a singer heard was accepted.
export type ConfirmedArrangement = {
  recording: string;
  filename: string;
  sha256: string;
  label: string;
  backgroundTimbre: BackgroundTimbre;
  revision?: number;
};

export function checkReceipt(value: unknown, recording: string): ConfirmedArrangement {
  const r = value as Partial<ConfirmedArrangement> | null;
  if (!r || !/^[a-f0-9]{64}$/.test(recording) || r.recording !== recording ||
      typeof r.filename !== 'string' || !auditionFilename(AUDITION_PATH + r.filename) ||
      typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256) ||
      typeof r.label !== 'string' || !r.label.trim() || r.label.length > 90 ||
      !['piano', 'original'].includes(r.backgroundTimbre ?? '') ||
      (r.revision !== undefined && (!Number.isSafeInteger(r.revision) || r.revision < 1)))
    throw Error('本机确认版记录不完整，未打开工程。');
  return r as ConfirmedArrangement;
}

export async function findConfirmedArrangement(file: File, signal: AbortSignal) {
  // No fingerprint to remote deployments, and never upload the recording.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
  const recording = await assetDigest(new Uint8Array(await file.arrayBuffer()));
  signal.throwIfAborted();
  const res = await fetch(AUDITION_PATH + 'confirmed-' + recording + '.json', {
    cache: 'no-store', redirect: 'error', signal,
  });
  if (res.status === 204) return;
  if (!res.ok) throw Error('暂时无法核对本机确认版。');
  return checkReceipt(await res.json(), recording);
}

export async function openConfirmedArrangement(
  receipt: ConfirmedArrangement,
  signal: AbortSignal,
): Promise<WorkspaceState> {
  const bytes = await readAuditionBytes(receipt, signal);
  const copy = await importProjectBundle(bytes, {
    document: 'arrangement', assetNamespace: receipt.sha256, expectedRecording: receipt.recording,
  });
  signal.throwIfAborted();
  // Fresh project identities protect earlier edits; content-addressed audio
  // can be reused. Note IDs, links, measure maps and manual locks stay intact.
  for (const project of [copy.source, copy.arrangement, copy.comparison]) {
    if (project) project.id = crypto.randomUUID();
  }
  // The header and project library use the source title, which can still
  // carry an earlier draft number. Only rename the new editable workspace.
  copy.source.title = receipt.label.trim();
  const meta = copy.arrangement!.arrangement!;
  meta.preferred = true;
  if (meta.revision === undefined && receipt.revision !== undefined) meta.revision = receipt.revision;
  if (copy.comparison?.arrangement?.preferred) copy.comparison.arrangement.preferred = false;
  copy.backgroundTimbre = receipt.backgroundTimbre;
  return copy;
}
