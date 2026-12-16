// Make a fresh private listening draft, never an arrangement from an earlier answer.
// node scripts/pop-audition.mjs SOURCE NEW_DIR [--groove] [--lead=PART_ID] [--include-unverified]
import { createHash } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { publishScore } from './audition-score.mjs';

const [input, out, ...flags] = process.argv.slice(2);
if (!input || !out || flags.some(f => !['--groove','--include-unverified'].includes(f) && !/^--lead=.+$/.test(f)))
  throw Error('Usage: node scripts/pop-audition.mjs SOURCE NEW_DIR [--groove] [--lead=PART_ID] [--include-unverified]');
const root = fileURLToPath(new URL('../', import.meta.url));
const file = resolve(input), dir = resolve(out);
if (await lstat(dir).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; }))
  throw Error('Refusing to overwrite an existing audition: ' + dir);
const bytes = await readFile(file);
if (bytes.length > 30_000_000) throw Error('Score must be under 30 MB; pass a score or completed job JSON, not its audio.');
const vite = await createServer({ root, configFile:false, server:{ middlewareMode:true, hmr:false, watch:null }, appType:'custom', optimizeDeps:{ noDiscovery:true, include:[] } });
try {
  const { importScoreFile } = await vite.ssrLoadModule('/src/lib/import.ts');
  const { parseProject } = await vite.ssrLoadModule('/src/lib/storage.ts');
  const { analyzeSong, recommendDraft, smallChoir } = await vite.ssrLoadModule('/src/lib/arrangementAdvisor.ts');
  const { preferredArrangementLead, changeArrangementMethod } = await vite.ssrLoadModule('/src/lib/arrangementDefaults.ts');
  const { generateRecommendedVersion } = await vite.ssrLoadModule('/src/lib/arrangementVersions.ts');
  const { validateProject } = await vite.ssrLoadModule('/src/lib/music.ts');
  let source, job;
  if (/\.json$/i.test(file)) {
    const raw = JSON.parse(bytes);
    if ('status' in raw && (!raw.project || raw.status !== 'complete')) throw Error('The recognition job did not return a completed score.');
    job = raw.status === 'complete' ? raw : undefined;
    source = parseProject(JSON.stringify(job ? job.project : raw));
  } else if (/\.(midi?|mxl|musicxml|xml)$/i.test(file)) {
    source = await importScoreFile(new File([bytes], basename(file)));
  } else throw Error('Pass the original score (JSON, MIDI or MusicXML) or a completed recognition response.');
  if (source.arrangement) throw Error('Input is already an arrangement. Open the source score instead.');
  const leadId = flags.find(f => f.startsWith('--lead='))?.slice(7);
  const lead = leadId ? source.parts.find(p => p.id === leadId) : preferredArrangementLead(source);
  if (!lead || lead.role === 'percussion' || !lead.notes.some(n => n.midi !== null && n.velocity > 0)) throw Error('No usable lead.');
  const analysis = analyzeSong(source, lead);
  let options = recommendDraft(source, lead, { ...smallChoir }, analysis);
  const groove = flags.includes('--groove');
  if (groove) {
    if (!analysis.bass || !source.chords.length) throw Error('A groove audition needs an identifiable bass part and source chords.');
    options = { ...changeArrangementMethod(options, { engine:'groove', bassPartId:analysis.bass.id }),
      bassDevelopment:analysis.recurringBass ? 'phrase' : undefined };
  }
  // This is a full-song audition: retain intro, interludes and ending even if the advisor suggests cuts.
  options = { ...options, trimIntroBars:undefined, grooveEndBar:undefined, sourceInterludes:'preserve', transpose:0,
    ...(flags.includes('--include-unverified') ? {leadOwnershipPolicy:'include-unverified'} : {}) };
  const { project } = generateRecommendedVersion(source, options);
  const errors = validateProject(project);
  if (errors.length) throw Error(errors.join('; '));
  if (project.measures !== source.measures) throw Error('Full-score audition changed the measure count.');
  const voices = project.parts.map(p => ({ id:p.id, name:p.shortName, attacks:p.notes.filter(n => n.midi !== null && n.velocity > 0).length }));
  if (voices.length !== 5 || voices.some(v => !v.attacks)) throw Error('Expected five non-empty singer parts.');
  const evidence = { inputSha256:createHash('sha256').update(bytes).digest('hex'), jobId:job?.id, sourceKind:source.source.kind,
    sourceMeasures:source.measures, leadId:lead.id, mode:groove ? 'explicit-groove' : 'recommended', options:project.arrangement.options,
    decision:project.arrangement.decision, choir:voices, scoreOnlyBundle:true,
    ...(project.arrangement.report.leadOwnership ? {leadOwnership:project.arrangement.report.leadOwnership} : {}) };
  // publishScore audits MusicXML/ABC and writes a portable, offline score. Do not bundle master recordings.
  function scoreOnly(score) {
    const copy = structuredClone(score);
    delete copy.originalAudio; delete copy.source.pages;
    for (const part of copy.parts) delete part.stemUrl;
    return copy;
  }
  await publishScore(vite, dir, scoreOnly(source), scoreOnly(project), { 'evidence.json':evidence });
  console.log(JSON.stringify({ directory:join(dir,'score.coro'), bars:project.measures, ...evidence }, null, 2));
} finally { await vite.close(); }
