import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);

function writerArgs(path, bytes, { delivery = false } = {}) {
  const sha = createHash('sha256').update(bytes).digest('hex');
  return ['-B', '-m', 'server.experiment_bundle', resolve(path),
    String(bytes.byteLength), sha, delivery ? 'delivery' : 'experiment'];
}

// Kept for existing synchronous offline scripts. Bound a stalled pipe.
export function writeExperimentBundle(path, bytes, options) {
  execFileSync('python3', writerArgs(path, bytes, options), { cwd, input: bytes, timeout: 120_000 });
}

// On macOS, synchronous child input can stall just before EOF with a large
// bundle. End the stream explicitly and wait for validation and publication.
export async function writeExperimentBundleAsync(path, bytes, options) {
  const done = run('python3', writerArgs(path, bytes, options), { cwd, timeout: 120_000 });
  const { stdin } = done.child;
  // The writer may refuse an existing destination before reading the body.
  // Preserve that more useful error if the pipe also closes early.
  let pipeError;
  stdin.on('error', (error) => { pipeError = error; });
  stdin.end(bytes);
  await done;
  if (pipeError) throw pipeError;
}
