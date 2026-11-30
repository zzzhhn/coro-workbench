import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const frontendRuntimePath = '/__coro/frontend-runtime';

export function frontendIdentity(root, backendPort) {
  const checkout = realpathSync(root);
  const hash = createHash('sha256');
  function add(relative) {
    hash.update(relative + '\0');
    hash.update(readFileSync(join(checkout, relative)));
    hash.update('\0');
  }
  function visit(directory) {
    for (const entry of readdirSync(join(checkout, directory), { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const relative = directory + '/' + entry.name;
      if (entry.isDirectory()) visit(relative);
      else if (entry.isFile()) add(relative);
    }
  }
  for (const file of ['index.html', 'vite.config.ts', 'package-lock.json']) add(file);
  visit('src');
  return {
    kind: 'coro-workbench-dev',
    workspaceId: createHash('sha256').update(checkout).digest('hex').slice(0, 16),
    codeHash: hash.digest('hex'),
    backendPort,
  };
}

export function frontendMismatch(actual, expected) {
  if (actual?.kind !== expected.kind || !actual.codeHash || !actual.workspaceId)
    return '前端版本无法确认，端口上可能是旧版页面或静态预览';
  if (actual.workspaceId !== expected.workspaceId) return '另一个检出目录正在提供工作台';
  if (actual.codeHash !== expected.codeHash) return '工作台源码指纹与本次启动不一致';
  if (actual.backendPort !== expected.backendPort) return '工作台连到了其他后端端口';
}
