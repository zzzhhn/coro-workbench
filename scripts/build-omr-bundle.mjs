// Build an importable .coro from one completed OMR job on this machine.
//
//   node scripts/build-omr-bundle.mjs <job-id-or-job.json> <output.coro> [tempo]
//
// Runs the same projectFromOmr and createProjectBundle the app uses, so the
// file exercises the production import path (page images, review data, parts).
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';

const origin = process.env.CORO_ORIGIN ?? 'http://127.0.0.1:8765';
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, init) =>
  nativeFetch(typeof url === 'string' && url.startsWith('/') ? origin + url : url, init);

const [target, output, tempo = '93'] = process.argv.slice(2);
if (!target || !output) throw new Error('Usage: node scripts/build-omr-bundle.mjs <job id or job.json> <output.coro> [tempo]');
const job = target.endsWith('.json')
  ? JSON.parse(readFileSync(target, 'utf8'))
  : await (await fetch(`/api/omr/jobs/${target}`)).json();
if (job.status !== 'complete') throw new Error(`Job is ${job.status}; wait for it to finish.`);

const server = await createServer({ server: { middlewareMode: true }, logLevel: 'error' });
try {
  const { projectFromOmr } = await server.ssrLoadModule('/src/lib/import.ts');
  const { createProjectBundle } = await server.ssrLoadModule('/src/lib/projectBundle.ts');
  const project = projectFromOmr(job, Number(tempo));
  const bytes = await createProjectBundle({ source: project, active: 'source', savedAt: new Date().toISOString() }, false);
  writeFileSync(output, bytes);
  console.log(JSON.stringify({
    output, bytes: bytes.length, measures: project.measures,
    parts: project.parts.map((part) => [part.name, part.notes.length]),
  }));
} finally {
  await server.close();
}
