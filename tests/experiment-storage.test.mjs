import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeExperimentBundle, writeExperimentBundleAsync } from '../scripts/experiment-storage.mjs';

test('the asynchronous offline writer drains a partial final block and preserves a prior delivery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'coro-stdin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, 'one.coro');
  const second = join(root, 'two.coro');
  const body = new Uint8Array(5 * 1024 ** 2 + 107).subarray(7);
  body.fill(4);
  await writeExperimentBundleAsync(first, body, { delivery: true });
  const next = Buffer.from(body);
  next[next.length - 1] = 35;
  await writeExperimentBundleAsync(second, next);
  await assert.rejects(writeExperimentBundleAsync(first, next), /FileExistsError/);
  assert.ok((await readFile(first)).equals(body));
  assert.ok((await readFile(second)).equals(next));
  assert.deepEqual((await readdir(root)).sort(), ['one.coro', 'two.coro']);
  const small = join(root, 'old-script.coro');
  writeExperimentBundle(small, body.subarray(0, 128));
  assert.ok((await readFile(small)).equals(body.subarray(0, 128)));
});
