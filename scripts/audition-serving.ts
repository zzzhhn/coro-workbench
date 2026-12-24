import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { AUDITION_MAX_BYTES, AUDITION_PATH, auditionFilename } from '../src/lib/auditionPath';

export function serveAuditions(root: string): Plugin {
  const middleware: Connect.NextHandleFunction = (request, response, next) => {
    const path = request.url?.split('?')[0] ?? '';
    if (!path.startsWith(AUDITION_PATH)) return next();
    const stop = (status: number) => {
      response.statusCode = status;
      response.end();
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return stop(405);
    const receipt = /^confirmed-[a-f0-9]{64}\.json$/.test(path.slice(AUDITION_PATH.length));
    void (async () => {
      // Exact recording lookups only. Do not expose a list of private works.
      const filename = receipt ? path.slice(AUDITION_PATH.length) : auditionFilename(decodeURIComponent(path));
      if (!filename) return stop(404);
      const directory = join(await realpath(root), 'output', 'auditions');
      if ((await realpath(directory)) !== directory) return stop(404);
      const file = join(directory, filename);
      const stats = await lstat(file);
      if (!stats.isFile() || stats.size > (receipt ? 2048 : AUDITION_MAX_BYTES)) return stop(404);
      response.setHeader('Content-Type', receipt ? 'application/json' : 'application/octet-stream');
      response.setHeader('Content-Length', stats.size);
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (request.method === 'HEAD') return response.end();
      const stream = createReadStream(file);
      response.on('close', () => stream.destroy());
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    })().catch((error) => {
      if (receipt && error.code === 'ENOENT') {
        response.setHeader('Cache-Control', 'no-store');
        return stop(204);
      }
      stop(404);
    });
  };
  return {
    name: 'coro-local-auditions',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
