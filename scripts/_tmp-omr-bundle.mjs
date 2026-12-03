import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
const server = await createServer({ server: { middlewareMode: true }, logLevel: 'error' });
try {
  const origin = 'http://127.0.0.1:8765';
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => nativeFetch(typeof url === 'string' && url.startsWith('/') ? origin + url : url, init);
  const { projectFromOmr } = await server.ssrLoadModule('/src/lib/import.ts');
  const { createProjectBundle } = await server.ssrLoadModule('/src/lib/projectBundle.ts');
  const job = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const project = projectFromOmr(job, 93);
  const bytes = await createProjectBundle({ source: project, active: 'source', savedAt: new Date().toISOString() }, false);
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ bytes: bytes.length, pages: project.source.pages?.length }));
} finally { await server.close(); }
