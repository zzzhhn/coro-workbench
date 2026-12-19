// A non-mutating check for two independent installations. It never consults
// the project library, approved arrangements, upload history, or saved choir.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { backendMismatch, corePorts, runtimeIdentity } from './runtime.mjs';
import { frontendIdentity, frontendMismatch, frontendRuntimePath } from './frontend-runtime.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { values } = parseArgs({ options: { live: { type: 'boolean' }, source: { type: 'string' } } });
const ports = corePorts();
const digest = (value) => createHash('sha256').update(value).digest('hex');
const ensemble = { Solo: 2, S: 2, A: 2, T: 1, B: 1, VP: 1 };
const frontend = frontendIdentity(root, ports.backend);
const backend = runtimeIdentity(root);
const bank = 'soundfonts/pop_voice.json';
const voice = digest(readFileSync(join(root, 'public', bank)));
const revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();

async function liveCheck() {
  const request = async (port, path) => {
    const r = await fetch('http://127.0.0.1:' + port + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + path);
    return r;
  };
  const ui = await (await request(ports.frontend, frontendRuntimePath)).json();
  const mismatch = frontendMismatch(ui, frontend);
  if (mismatch) throw new Error(mismatch);
  // Check the route actually used by a browser, not just a direct API probe.
  const health = await (await request(ports.frontend, '/api/health')).json();
  const wrong = backendMismatch(health, backend);
  if (wrong) throw new Error(wrong);
  if (health.runtime.revision !== revision)
    throw new Error('运行服务的提交与当前 checkout 不符，请重新启动。');
  if (digest(new Uint8Array(await (await request(ports.frontend, '/' + bank)).arrayBuffer())) !== voice)
    throw new Error('正在提供的排练音色与本机文件不符。');
  const { arrangementDraft, demucs, game, quality, vocalNotes, enhancedVocals, harmony } = health.engines;
  const checks = {
    draft: arrangementDraft?.ready,
    kara2: arrangementDraft?.kara2Installed,
    separation: demucs?.ready,
    transcription: game?.ready,
    quality: quality?.ready,
  };
  const missing = Object.keys(checks).filter((k) => !checks[k]);
  if (missing.length) throw new Error('缺少录音编配组件 ' + missing.join(', '));
  return {
    ...checks,
    python: health.runtime.python,
    game: game.model,
    steps: game.steps,
    demucs: demucs.model,
    demucsVersion: demucs.version,
    optional: {
      vocalNotes: !!vocalNotes?.ready,
      enhancedVocals: !!enhancedVocals?.ready,
      harmony: !!harmony?.ready,
    },
  };
}

const live = values.live ? await liveCheck() : undefined;
const vite = await createServer({
  root,
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  logLevel: 'error',
});
try {
  const { createDemoProject } = await vite.ssrLoadModule('/src/lib/demo.ts');
  const { validateProject } = await vite.ssrLoadModule('/src/lib/music.ts');
  const { preferredArrangementLead } = await vite.ssrLoadModule('/src/lib/arrangementDefaults.ts');
  const { recommendDraft } = await vite.ssrLoadModule('/src/lib/arrangementAdvisor.ts');
  const { generateRecommendedVersion, musicalContent } = await vite.ssrLoadModule(
    '/src/lib/arrangementVersions.ts',
  );
  const { sourceMeasureNumbers } = await vite.ssrLoadModule('/src/lib/arrangementForm.ts');
  const { currentVocalLayers } = await vite.ssrLoadModule('/src/lib/independentVocals.ts');
  const input = values.source === undefined ? null : readFileSync(values.source);
  const source = input ? JSON.parse(input.toString('utf8')) : createDemoProject();
  if (
    !source?.source?.kind ||
    'workspace' in source ||
    'arrangement' in source ||
    validateProject(source).length
  )
    throw new Error('只接受单独的有效原谱 JSON。请勿提供已编配的作品或整个工作区。');
  const original = JSON.stringify(source);
  const lead = preferredArrangementLead(source);
  if (!lead) throw new Error('没有可用主旋律。');
  const options = recommendDraft(source, lead, ensemble);
  const { project } = generateRecommendedVersion(source, options);
  if (JSON.stringify(source) !== original || validateProject(project).length)
    throw new Error('原谱改变或编配校验失败。');
  const { tempo, timeSignature, key, chords, parts } = project;
  const layers = currentVocalLayers(source, lead);
  const tasks = ['countervoice', 'recorded-harmony', 'upper-answer', 'inner-pulse'];
  const roles = Object.fromEntries(tasks.map((task) => [
    task, parts.reduce((n, part) => n + part.notes.filter(event => event.vocalTask === task).length, 0),
  ]));
  const score = digest(
    JSON.stringify([
      tempo,
      timeSignature,
      key,
      chords,
      sourceMeasureNumbers(project),
      musicalContent(project),
      parts.map((p) => [p.symbols, p.volume, p.pan]),
    ]),
  );
  console.log(
    JSON.stringify(
      {
        revision,
        node: process.version,
        frontend: frontend.codeHash,
        backend: backend.codeHash,
        voice,
        live,
        input: input ? digest(input) : 'Blue Hour',
        ensemble,
        method: project.arrangement.options.engine,
        writing: project.arrangement.options.vocalWriting,
        ...(options.vocalWriting === 'ensemble-2' ? {
          vocals: {
            evidence: source.source.analysis?.independentVocals?.version ?? null,
            currentPhrases: layers.length,
            events: roles,
          },
        } : {}),
        score,
        lines: parts.map((p) => ({ role: p.role, events: p.notes.length })),
      },
      null,
      2,
    ),
  );
} finally {
  await vite.close();
}
