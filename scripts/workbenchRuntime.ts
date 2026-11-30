import type { Plugin } from 'vite';
import { frontendIdentity, frontendRuntimePath } from './frontend-runtime.mjs';

export function reportWorkbenchRuntime(backendPort: number): Plugin {
  return {
    name: 'coro-workbench-runtime',
    configureServer(server) {
      server.middlewares.use(frontendRuntimePath, (_request, response) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(frontendIdentity(server.config.root, backendPort)));
      });
    },
  };
}
