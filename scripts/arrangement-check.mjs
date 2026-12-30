// A non-mutating check for two independent installations. It never consults
// the project library, approved arrangements, upload history, or saved choir.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { loadAuditionNotationAudit } from './audit-audition-notation.mjs';
import { backendMismatch, corePorts, runtimeIdentity } from './runtime.mjs';
import { frontendIdentity, frontendMismatch, frontendRuntimePath } from './frontend-runtime.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { values } = parseArgs({
  options: {
    live: { type: 'boolean' }, source: { type: 'string' }, 'verify-export': { type: 'string' },
    ensemble: { type: 'string' }, 'with-vp': { type: 'boolean' }, 'full-length': { type: 'boolean' },
  },
});
const ports = corePorts();
const digest = (value) => createHash('sha256').update(value).digest('hex');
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
  server: { middlewareMode: true, ws: false, watch: null },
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
  const { recordingChoir, sameChoir } = await vite.ssrLoadModule('/src/lib/recordingChoir.ts');
  const { validEnsemble } = await vite.ssrLoadModule('/src/lib/arrangementEngines.ts');
  // Keep the public demo stable for the checkout test. Any input recording
  // takes the exact same first-draft path as the workbench.
  const plan = recordingChoir(source, lead);
  if (values['with-vp'] && (!plan?.rhythm || values.ensemble !== undefined))
    throw Error('此录音没有同人数的 VP 备选编制，或已经指定编制。');
  const explicit = values.ensemble === undefined ? undefined : JSON.parse(values.ensemble);
  if (values.ensemble !== undefined && !validEnsemble(explicit)) throw Error('请提供有效的编制 JSON。');
  const requested = explicit ?? (values['with-vp'] ? plan.rhythm : input ? plan?.profile :
    { Solo: 2, S: 2, A: 2, T: 1, B: 1, VP: 1 });
  const options = recommendDraft(source, lead, requested);
  const ensemble = options.ensemble;
  if (values['full-length']) {
    delete options.trimIntroBars;
    delete options.recordingIntro;
    delete options.omitNarrationAfter;
    delete options.grooveEndBar;
    if (options.sourceInterludes) options.sourceInterludes = 'preserve';
  }
  const { project } = generateRecommendedVersion(source, options);
  if (JSON.stringify(source) !== original || validateProject(project).length)
    throw new Error('原谱改变或编配校验失败。');
  const { parts } = project;
  const layers = currentVocalLayers(source, lead);
  const tasks = ['countervoice', 'recorded-lead', 'lead-response', 'recorded-harmony', 'upper-answer', 'inner-pulse', 'opening-call'];
  const roles = Object.fromEntries(tasks.map((task) => [
    task, parts.reduce((n, part) => n + part.notes.filter(event => event.vocalTask === task).length, 0),
  ]));
  function fingerprint(p) {
    return digest(
      JSON.stringify([
        p.tempo,
        p.timeSignature,
        p.key,
        p.chords,
        sourceMeasureNumbers(p),
        musicalContent(p),
        p.parts.map((part) => [part.symbols, part.volume, part.pan]),
      ]),
    );
  }
  const score = fingerprint(project);
  let rhythm;
  if (source.source.kind === 'audio' && options.engine !== 'written-choir') {
    const audit = await loadAuditionNotationAudit(vite);
    const { report, failures } = audit(project);
    const counts = ({ counts }) => ({
      notes: counts['sub-sixteenth-note'] ?? 0,
      rests: counts['sub-sixteenth-rest'] ?? 0,
    });
    const grid = project.arrangement.sungGrid;
    if (grid !== 'vocal-sixteenth') failures.push({ check: 'missing-vocal-grid' });
    rhythm = { grid, abc: counts(report.abc), xml: counts(report.xml),
      failures: failures.length, firstFailure: failures[0] };
    if (failures.length) process.exitCode = 1;
  }
  // Read a separately exported result only after generating and sealing this score.
  // A task ID, filename or local storage history cannot steer the arrangement.
  let exportMatches;
  if (values['verify-export'] !== undefined) {
    const actual = JSON.parse(readFileSync(values['verify-export'], 'utf8'));
    if (!actual?.arrangement?.options || 'workspace' in actual || validateProject(actual).length)
      throw new Error('请提供工作台单独导出的阿卡贝拉工程 JSON。');
    exportMatches = fingerprint(actual) === score
      && actual.arrangement.sungGrid === project.arrangement.sungGrid
      && validEnsemble(actual.arrangement.options.ensemble) && sameChoir(actual.arrangement.options.ensemble,ensemble)
      && actual.arrangement.options.engine === project.arrangement.options.engine
      && actual.arrangement.options.vocalWriting === project.arrangement.options.vocalWriting
      && actual.parts.length === parts.length && actual.parts.every((p, i) =>
        p.role === parts[i].role && p.id === parts[i].id && p.shortName === parts[i].shortName);
    if (!exportMatches) process.exitCode = 1;
  }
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
        ...(source.source.analysis?.quality?.scoreGuided ? { scoreGuided: true } : {}),
        sourceScore: fingerprint(source),
        ensemble,
        method: project.arrangement.options.engine,
        writing: project.arrangement.options.vocalWriting,
        ...(options.vocalWriting === 'ensemble-2' ? {
          vocals: {
            evidence: source.source.analysis?.independentVocals?.version ?? null,
            currentPhrases: layers.length,
            observations: source.source.analysis?.independentVocals
              ? digest(JSON.stringify(layers.map(({ kind, branch, notes, register }) => [
                  kind, branch, notes.map((n) => [
                    n.start, n.duration, n.midi, n.sourceStartMs, n.sourceEndMs, n.supportFrames, n.pairedFrames,
                  ]),
                  ...(register ? [register.main, register.distinctFrames] : []),
                  ...(register?.sharedFrames !== undefined ? ['shared', register.sharedFrames] : []),
                ])))
              : null,
            registerPairs: layers.filter((layer) => layer.register && layer.branch === 'backing').length,
            heldLeads: layers.filter((layer) => layer.branch === 'stereo').length,
            sharedLeads: layers.filter((layer) => layer.branch === 'stereo' && layer.register?.sharedFrames !== undefined).length,
            events: roles,
          },
        } : {}),
        score,
        exportMatches,
        rhythm,
        lines: parts.map((p) => ({ role: p.role, events: p.notes.length })),
      },
      null,
      2,
    ),
  );
} finally {
  await vite.close();
}
