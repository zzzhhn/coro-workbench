// Register an explicitly reviewed local audition, never the newest file by date.
import 'fake-indexeddb/auto';
import { lstat, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const [filename, label, backgroundTimbre = 'original', version] = process.argv.slice(2);
if (!label) throw Error('Usage: node scripts/confirm-arrangement.mjs NAME.coro LABEL [piano|original] [revision]');
const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const directory = join(root, 'output/auditions');
const server = await createServer({
  root, configFile: false, logLevel: 'error',
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const { AUDITION_PATH, auditionFilename, AUDITION_MAX_BYTES } = await server.ssrLoadModule('/src/lib/auditionPath.ts');
  const { importProjectBundle, readOriginalFile, assetDigest } = await server.ssrLoadModule('/src/lib/projectBundle.ts');
  const { checkReceipt } = await server.ssrLoadModule('/src/lib/confirmedArrangement.ts');
  if (!auditionFilename(AUDITION_PATH + filename) || await realpath(directory) !== directory)
    throw Error('Expected a local audition filename inside output/auditions.');
  const file = join(directory, filename);
  const stats = await lstat(file);
  if (!stats.isFile() || stats.size > AUDITION_MAX_BYTES) throw Error('Invalid local archive.');
  const bytes = await readFile(file);
  const sha256 = await assetDigest(bytes);
  const options = { document: 'arrangement', assetNamespace: sha256 };
  const { source, arrangement } = await importProjectBundle(bytes, options);
  if (!source.originalAudio) throw Error('This score has no attached source recording.');
  const original = await readOriginalFile(source.originalAudio);
  const recording = await assetDigest(new Uint8Array(await original.arrayBuffer()));
  const revision = version === undefined ? arrangement.arrangement?.revision : Number(version);
  if (arrangement.arrangement?.revision !== undefined && revision !== arrangement.arrangement.revision)
    throw Error('Revision conflicts with the score.');
  const receipt = checkReceipt({ recording, filename, sha256, label, backgroundTimbre, revision }, recording);
  // Exercise the same attachment checks as the actual importer before replacing the pointer.
  await importProjectBundle(bytes, { ...options, expectedRecording: recording });
  const target = join(directory, 'confirmed-' + recording + '.json');
  const temp = target + '.' + process.pid + '.tmp';
  await writeFile(temp, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(temp, target);
  console.log(label, arrangement.parts.length, 'parts,', arrangement.measures, 'bars,', recording.slice(0, 12), '→', sha256.slice(0, 12));
} finally {
  await server.close();
}
