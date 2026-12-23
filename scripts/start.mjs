import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backendMismatch, corePorts, runtimeIdentity, supportedNode } from './runtime.mjs';
import { frontendIdentity, frontendMismatch, frontendRuntimePath } from './frontend-runtime.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const children = new Set();
const ports = corePorts({});
const requested = corePorts();
if (requested.frontend !== ports.frontend || requested.backend !== ports.backend) {
  console.error('Coro 只启动一个工作台（5173 / 8765）。请取消自定义端口，或直接打开 Start-Coro.command。');
  process.exit(1);
}
if (!supportedNode(process.version)) {
  console.error('Unsupported Node.js version. Use the version in .nvmrc, then run npm run doctor.');
  process.exit(1);
}
let closing = false;

async function probe(url) {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(1200) });
  } catch {
    return undefined;
  }
}

function run(command, args, engine = false) {
  const child = spawn(command, args, {
    cwd: root, stdio: engine ? ['inherit', 'inherit', 'inherit', 'pipe'] : 'inherit',
  });
  children.add(child);
  child.on('error', (error) => {
    console.error(error.message);
    close(1);
  });
  child.on('exit', (code) => {
    children.delete(child);
    if (!closing && engine && code === 75) return startEngine();
    if (!closing) close(code ?? 1);
  });
  return child;
}

function close(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => close());

const python = path.join(root, '.venv', 'bin', 'python');
if (!existsSync(path.join(root, 'node_modules', 'vite'))) {
  console.error('Frontend dependencies are missing. Run npm ci first.');
  process.exit(1);
}
if (!existsSync(python)) {
  console.error(
    'Audio runtime is missing. Run ./scripts/setup-audio.sh first.\nFor score-only use: npm run dev',
  );
  process.exit(1);
}

const frontend = await probe(`http://127.0.0.1:${ports.frontend}${frontendRuntimePath}`);
if (frontend) {
  const identity = await frontend.json().catch(() => null);
  const mismatch = frontendMismatch(identity, frontendIdentity(root, ports.backend));
  if (mismatch || !frontend.ok) {
    console.error(`端口 ${ports.frontend}：${mismatch ?? '工作台无法读取'}。请核对正在使用的入口。`);
    process.exit(1);
  }
  console.log(`Using existing Coro workbench with matching source on ${ports.frontend}.`);
}

const backend = await probe(`http://127.0.0.1:${ports.backend}/api/health`);
if (backend) {
  const health = await backend.json().catch(() => null);
  const mismatch = backendMismatch(health, runtimeIdentity(root));
  if (mismatch || !backend.ok) {
    console.error((mismatch ?? '后端暂时未能响应') + '。请等当前任务结束后再试；如是旧启动器，请先关闭旧终端。');
    process.exit(1);
  }
  console.log(`Using existing Coro audio engine with matching source on ${ports.backend}.`);
}

let serving = !!frontend;
function startEngine() {
  const child = run(python, ['-m', 'server.local', String(ports.backend), '--notify-parent'], true);
  child.stdio[3].once('data', startFrontend);
}

function startFrontend() {
  if (serving || closing) return;
  serving = true;
  run(process.execPath, [
    'node_modules/vite/bin/vite.js',
    '--host',
    '127.0.0.1',
    '--port',
    String(ports.frontend),
    '--strictPort',
  ]);
}

if (!backend) startEngine();
else startFrontend();

if (!closing && children.size) {
  console.log(
    `\nCoro workbench: http://127.0.0.1:${ports.frontend}/\nLocal-only. Keep this terminal open. Ctrl+C stops only processes started here.\n`,
  );
} else if (!closing) {
  console.log('已在运行：http://127.0.0.1:5173/');
}
