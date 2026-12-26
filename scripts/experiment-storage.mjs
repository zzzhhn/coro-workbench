import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// For local offline scripts only. The bundle format and public export are unchanged.
export function writeExperimentBundle(path, bytes, { delivery = false } = {}) {
  const sha = createHash('sha256').update(bytes).digest('hex');
  execFileSync('python3', ['-B', '-m', 'server.experiment_bundle', resolve(path),
    String(bytes.byteLength), sha, delivery ? 'delivery' : 'experiment'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: bytes,
  });
}
