import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { publishScore } from '../scripts/audition-score.mjs';
import { loadAuditionNotationAudit } from '../scripts/audit-audition-notation.mjs';
import { backendMismatch, corePorts, runtimeIdentity, supportedNode } from '../scripts/runtime.mjs';

test('independent checkouts can compare a public draft without a project library or a listening reference', () => {
  const run = () => JSON.parse(execFileSync(process.execPath, ['scripts/arrangement-check.mjs'], { encoding:'utf8' }));
  const first = run();
  assert.deepEqual(first, run());
  assert.equal(first.input, 'Blue Hour');
  assert.equal(first.lines.filter(p => p.role === 'lead' && p.events).length, 2);
  assert.equal(first.lines.filter(p => p.role === 'percussion' && p.events).length, 1);
  assert.equal(first.live, undefined);
  assert.ok(!JSON.stringify(first).includes(process.cwd()));
  for (const k of ['frontend', 'backend', 'voice', 'score']) assert.match(first[k], /^[a-f0-9]{64}$/);
});

test('check the same recorded material across jobs, and reject a changed exported line', async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'coro-check-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const input = path.join(folder, 'source.json');
  const output = path.join(folder, 'arrangement.json');
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { recording } = await vite.ssrLoadModule('/tests/fixtures/vocalRecording.ts');
  const { recommendDraft } = await vite.ssrLoadModule('/src/lib/arrangementAdvisor.ts');
  const { generateRecommendedVersion } = await vite.ssrLoadModule('/src/lib/arrangementVersions.ts');
  const source = recording();
  const seats = { Solo: 2, S: 2, A: 2, T: 1, B: 1, VP: 1 };
  const { project } = generateRecommendedVersion(source, recommendDraft(source, source.parts[0], seats));
  function check(expectedStatus) {
    writeFileSync(input, JSON.stringify(source));
    writeFileSync(output, JSON.stringify(project));
    const run = spawnSync(process.execPath, [
      'scripts/arrangement-check.mjs', '--source', input, '--ensemble', JSON.stringify(seats), '--verify-export', output,
    ], { encoding: 'utf8' });
    assert.equal(run.status, expectedStatus, run.stderr);
    return JSON.parse(run.stdout);
  }
  const first = check(0);
  assert.equal(first.exportMatches, true);
  assert.deepEqual(first.rhythm, {
    grid: 'vocal-sixteenth', abc: { notes: 0, rests: 0 }, xml: { notes: 0, rests: 0 }, failures: 0,
  });
  delete project.arrangement.sungGrid;
  assert.equal(check(1).exportMatches, false);
  project.arrangement.sungGrid = 'vocal-sixteenth';
  const automatic = JSON.parse(execFileSync(process.execPath, ['scripts/arrangement-check.mjs', '--source', input], { encoding:'utf8' }));
  assert.equal(automatic.ensemble.Solo, 1);
  assert.equal(automatic.ensemble.VP, 1);
  assert.notEqual(automatic.score, first.score);
  assert.match(first.vocals.observations, /^[a-f0-9]{64}$/);
  source.id = 'second-local-job';
  source.source.filename = 'other-name.wav';
  project.parts.flatMap(p => p.notes).find(n => n.vocalTask === 'countervoice').duration /= 2;
  const second = check(1);
  assert.equal(second.exportMatches, false);
  assert.notEqual(first.input, second.input);
  assert.equal(first.sourceScore, second.sourceScore);
  assert.equal(first.vocals.observations, second.vocals.observations);
  assert.equal(first.score, second.score);
});

test('rejects wrong workspace, stale source and legacy unidentified servers', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'coro-runtime-'));
  try {
    mkdirSync(path.join(root, 'server'));
    writeFileSync(path.join(root, 'server/app.py'), 'before');
    const identity = runtimeIdentity(root);
    const health = { localOnly: true, engines: { basicPitch: {} }, runtime: identity };
    assert.equal(backendMismatch(health, identity), undefined);
    assert.match(backendMismatch({ ...health, runtime: undefined }, identity), /无法确认/);
    assert.match(backendMismatch(health, { ...identity, workspaceId: 'elsewhere' }), /另一份/);
    assert.match(backendMismatch({ ...health, runtime: { ...identity, revision: 'older' } },
      { ...identity, revision: 'current' }), /提交/);
    writeFileSync(path.join(root, 'server/app.py'), 'after');
    assert.match(backendMismatch(health, runtimeIdentity(root)), /旧版本/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
test('matches installed Vite and Vitest Node requirements', () => {
  for (const version of ['22.12.0', '22.18.0', '24.0.0', '26.0.0'])
    assert.equal(supportedNode(version), true);
  for (const version of ['20.19.0', '22.11.0', '23.0.0', '25.5.0'])
    assert.equal(supportedNode(version), false);
});

test('diagnostics can target other ports but the workbench never launches a second pair', () => {
  assert.deepEqual(corePorts({}), { backend: 8765, frontend: 5173 });
  assert.deepEqual(corePorts({ CORO_BACKEND_PORT: '8775', CORO_FRONTEND_PORT: '5183' }), { backend: 8775, frontend: 5183 });
  assert.throws(() => corePorts({ CORO_BACKEND_PORT: '80' }), /Invalid Coro port/);
  const attempt = spawnSync(process.execPath, ['scripts/start.mjs'], {
    env: { ...process.env, CORO_FRONTEND_PORT: '5183', CORO_BACKEND_PORT: '8775' },
    encoding: 'utf8', timeout: 3000,
  });
  assert.equal(attempt.status, 1);
  assert.match(attempt.stderr, /5173.*8765/);
});

test('audition publishing audits timing before staging and preserves older versions', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'coro-audition-'));
  t.after(() => rmSync(root, { recursive: true }));
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());

  const { createBlankProject } = await vite.ssrLoadModule('/src/lib/demo.ts');
  const project = createBlankProject();
  project.measures = 1;
  project.parts[0].notes = [
    { id: 'quarter', midi: 60, start: 0, duration: 1, velocity: 0.8, articulation: 'staccato' },
    { id: 'arpeggio-low', midi: 62, start: 1, duration: 1, velocity: 0.8, arpeggio: true },
    { id: 'arpeggio-high', midi: 65, start: 1, duration: 1, velocity: 0.8, arpeggio: true },
  ];
  project.parts.push({
    ...project.parts[0],
    id: 'voice-percussion',
    role: 'percussion',
    clef: 'percussion',
    notes: [36, 42, 27].map((midi, start) => ({
      id: `drum-${midi}`, midi, start, duration: 1, velocity: 0.8, articulation: 'staccato',
    })),
  });
  let xml;
  let exportCount = 0;
  const loader = (changeXml) => ({
    async ssrLoadModule(id) {
      const module = await vite.ssrLoadModule(id);
      if (id !== '/src/lib/music.ts') return module;
      return {
        ...module,
        toMusicXml(project) {
          exportCount++;
          xml = changeXml(module.toMusicXml(project));
          return xml;
        },
      };
    },
  });

  const published = path.join(root, 'fresh');
  await publishScore(loader((score) => score), published, project, project, {});
  assert.equal(exportCount, 1);
  assert.equal(await readFile(path.join(published, 'score.musicxml'), 'utf8'), xml);
  await assert.rejects(access(path.join(published, 'ensemble-entrances.json')), { code: 'ENOENT' });

  const invalid = path.join(root, 'uncreated', 'bad');
  const wrongBeat = loader((score) => {
    assert.ok(score.includes('<duration>960</duration>'));
    return score.replace('<duration>960</duration>', '<duration>480</duration>');
  });
  await assert.rejects(publishScore(wrongBeat, invalid, project, project, {}), /xml-measure-clock/);
  assert.equal(exportCount, 2);
  await assert.rejects(access(path.dirname(invalid)), { code: 'ENOENT' });

  const legacy = path.join(root, 'legacy');
  const legacyXml = path.join(legacy, 'score.musicxml');
  mkdirSync(legacy);
  writeFileSync(legacyXml, xml);
  await assert.rejects(publishScore(wrongBeat, legacy, project, project, {}), /试听目录已存在/);
  assert.equal(exportCount, 2);
  assert.equal(await readFile(legacyXml, 'utf8'), xml);

  const withBeat = structuredClone(project);
  withBeat.measures = 3;
  const [lead, beat] = withBeat.parts;
  lead.notes = [{ id: 'pad', start: 2, midi: 60, duration: 4, velocity: .7 }];
  withBeat.parts.push({ ...lead, id: 'second', role: 'harmony',
    notes: [{ id: 'entry', start: 4, midi: 64, duration: 1, velocity: .7 }] });
  beat.notes = [4, 8].flatMap(start => [0, .5, 1, 2, 3].map(t => ({
    id: 'tap-' + (start + t), start: start + t, midi: t ? 42 : 36, duration: .5, velocity: .7,
  })));
  const take = path.join(root, 'entrance');
  const original = structuredClone(withBeat);
  await publishScore(vite, take, withBeat, withBeat, {});
  assert.deepEqual(withBeat, original);
  const cues = JSON.parse(await readFile(path.join(take, 'ensemble-entrances.json'), 'utf8'));
  assert.deepEqual(cues, [{ bar: 2, vpAttacks: [0, 5, 5], attacks: ['second'],
    carried: [lead.id], pickups: [], samePitches: [60], leaps: [] }]);
});

test('audition publishing rejects short written notes and rests even when both exporters agree', async t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'coro-rhythm-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const vite = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { recording } = await vite.ssrLoadModule('/tests/fixtures/vocalRecording.ts');
  const audit = await loadAuditionNotationAudit(vite);
  const source = recording(120);
  const project = structuredClone(source);
  project.measures = 1;
  project.chords = [];
  project.parts = [project.parts[2]];
  project.arrangement = { sungGrid: 'vocal-sixteenth',
    options: { preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: false, transpose: 0 }, report: { warnings: [], changes: [], ranges: [] } };
  const bass = project.parts[0];
  const hit = (start, duration, origin = 'arranged') => ({
    id: 'hit-' + start, start, duration, origin, velocity: .7, midi: 43,
  });
  // A 32nd note, a 64th rest, a dotted 32nd, then a 32nd rest.
  bass.notes = [hit(0, .125), hit(.1875, .1875), hit(.5, .5)];
  const clean = audit(project);
  assert.deepEqual(clean.failures, []);
  for (const format of ['abc', 'xml']) {
    assert.equal(clean.report[format].counts['sub-sixteenth-note'] ?? 0, 0);
    assert.equal(clean.report[format].counts['sub-sixteenth-rest'] ?? 0, 0);
  }
  // Emulate both renderers and the performance projection accidentally
  // using the same unquantized schedule. Semantic agreement cannot catch it.
  const raw = structuredClone(project);
  delete raw.arrangement.sungGrid;
  assert.deepEqual(audit(raw).failures, []);
  const broken = {
    async ssrLoadModule(id) {
      const module = await vite.ssrLoadModule(id);
      if (id === '/src/lib/music.ts') return { ...module, toAbc: () => module.toAbc(raw), toMusicXml: () => module.toMusicXml(raw) };
      if (id === '/src/lib/midiNotation.ts') return { ...module, projectArrangementNotation: () => raw };
      return module;
    },
  };
  const { failures } = (await loadAuditionNotationAudit(broken))(project);
  for (const format of ['abc', 'xml']) {
    const rows = failures.filter(f => f.format === format && f.part === bass.id && f.measure === 1);
    assert.ok(rows.some(f => f.check === 'sub-sixteenth-note' && f.written === .125 && f.beat === 1));
    assert.ok(rows.some(f => f.check === 'sub-sixteenth-rest' && f.written === .0625));
    assert.ok(rows.some(f => f.check === 'sub-sixteenth-note' && f.written === .1875));
  }
  assert.ok(failures.every(f => f.check.startsWith('sub-sixteenth-')));
  const dir = path.join(folder, 'draft');
  await assert.rejects(publishScore(broken, dir, source, project, {}), /第 1 小节.*sub-sixteenth/);
  await assert.rejects(access(dir), { code: 'ENOENT' });
  bass.notes = bass.notes.map(n => ({ ...n, origin: 'manual' }));
  assert.deepEqual(audit(project).failures, []);

  // Performed duration is shorter than the written value in a tuplet.
  bass.notes = [0, 1, 2].map(index => ({
    ...hit(index / 6, 1 / 6),
    sourceTuplet: { group: 'triplet', index, count: 3, actual: 3, normal: 2, type: '16th', dots: 0 },
  }));
  const triplet = audit(project);
  assert.deepEqual(triplet.failures, []);
  for (const format of ['abc', 'xml']) assert.equal(triplet.report[format].allRatios['3:2'], 3);

  // A grace group decorates a regular note. The host's old release
  // must not force a 32nd or hide a lost grace in either format.
  bass.notes = [hit(0, 1), hit(1, .125), hit(1.125, .625), hit(2, 1)];
  bass.notes[1].graceBefore = [45, 47].map(midi => ({ midi, hostMidi: 43, type: 'eighth', slash: true }));
  const grace = audit(project);
  assert.deepEqual(grace.failures, []);
  assert.equal(grace.notation.parts[0].notes[1].duration, .25);
  assert.equal(grace.report.semantic[0].preparedAbcGraces.expected, 1);
  const stripped = structuredClone(project);
  delete stripped.parts[0].notes[1].graceBefore;
  const lost = await loadAuditionNotationAudit({
    async ssrLoadModule(id) {
      const mod = await vite.ssrLoadModule(id);
      return id === '/src/lib/music.ts' ? { ...mod, toAbc: () => mod.toAbc(stripped), toMusicXml: () => mod.toMusicXml(stripped) } : mod;
    },
  });
  assert.deepEqual(lost(project).failures.map(f => f.check).sort(), ['preparedAbcGraces', 'rawAbcGraces', 'xmlGraces']);
});

test('notation audit checks spoken rhythms alongside sung notes and kit pitches', async (t) => {
  const vite = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  const { createBlankProject } = await vite.ssrLoadModule('/src/lib/demo.ts');
  const music = await vite.ssrLoadModule('/src/lib/music.ts');
  const p = createBlankProject();
  p.measures = 1;
  p.key = 'F';
  const solo = p.parts[0];
  Object.assign(solo, { name: 'Solo', program: 52, role: 'lead', notes: [
    { id: 'say', start: 0, duration: .5, midi: 38, velocity: .7, vocalDelivery: 'spoken' },
    { id: 'sing', start: .5, duration: .5, midi: 69, velocity: .7 },
    { id: 'count', start: 1, duration: 2.5, midi: 83, velocity: .7, vocalDelivery: 'spoken' },
    { id: 'chord', start: 3.5, duration: .5, midi: 65, velocity: .7 },
    { id: 'call', start: 3.5, duration: .5, midi: 57, velocity: .7, vocalDelivery: 'spoken' },
  ] });
  p.parts.push({ ...solo, id: 'vp', name: 'VP', role: 'percussion', clef: 'percussion', program: 0,
    notes: [{ id: 'hat', start: 0, duration: .5, midi: 42, velocity: .7 }] });
  const audit = async (change = {}) => (await loadAuditionNotationAudit({
    ssrLoadModule: id => id === '/src/lib/music.ts' ? { ...music, ...change } : vite.ssrLoadModule(id),
  }))(p);
  const { failures, report } = await audit();
  assert.deepEqual(failures, []);
  assert.equal(report.semantic[0].rawAbcVsProjectionTicks.actual, 5);
  for (const [id, edit] of [
    ['say', { vocalDelivery: undefined }], ['say', { duration: .25 }],
    ['sing', { midi: 67 }], ['chord', { midi: 62 }], ['hat', { midi: 46 }],
  ]) {
    const changed = structuredClone(p);
    Object.assign(changed.parts.flatMap(v => v.notes).find(n => n.id === id), edit);
    const altered = await audit({ toMusicXml: () => music.toMusicXml(changed) });
    assert.ok(altered.failures.some(row => row.check === 'xmlVsProjectionTicks'), id);
  }
  const missingHead = await audit({ toAbc: score => {
    const result = music.toAbc(score);
    return { ...result, abc: result.abc.replace('!style=x!', '!tenuto! ') };
  } });
  assert.ok(missingHead.failures.some(row => row.check === 'rawAbcVsProjectionTicks'));
});

test('frontend reuse requires the same worktree, source and backend target', async () => {
  const { frontendIdentity, frontendMismatch } = await import('../scripts/frontend-runtime.mjs');
  const root = mkdtempSync(path.join(tmpdir(), 'coro-frontend-'));
  try {
    mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
    for (const file of ['index.html', 'vite.config.ts', 'package-lock.json', 'src/lib/provenance.ts'])
      writeFileSync(path.join(root, file), 'first');
    const identity = frontendIdentity(root, 8765);
    assert.equal(frontendMismatch(identity, frontendIdentity(root, 8765)), undefined);
    assert.match(frontendMismatch(null, identity), /版本无法确认/);
    assert.match(frontendMismatch({ ...identity, workspaceId: 'other' }, identity), /另一个/);
    assert.match(frontendMismatch(identity, frontendIdentity(root, 8775)), /其他后端/);
    writeFileSync(path.join(root, 'src/lib/provenance.ts'), 'updated');
    assert.match(frontendMismatch(identity, frontendIdentity(root, 8765)), /指纹/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
