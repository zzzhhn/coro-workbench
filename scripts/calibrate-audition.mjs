// node scripts/calibrate-audition.mjs OUTPUT/first/WORK FEEDBACK.json
// A singer supplies a comment and a structured scope, just as in the workbench.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createServer } from 'vite';
import { checkFreeze } from './audition-freeze.mjs';
import { publishScore } from './audition-score.mjs';

const [parent, file] = process.argv.slice(2);
if (!parent || !file) throw Error('Expected an existing first or r1 directory and singer feedback.');
const load = async (path) => JSON.parse(await readFile(path, 'utf8'));
const dir = resolve(parent);
const stage = basename(dirname(dir));
const round = ['first', 'r1'].indexOf(stage) + 1;
if (!round) throw Error('At most two local calibration rounds are allowed.');
const history = await load(join(dir, round === 1 ? 'evidence.json' : 'decision.json'));
const { freeze, sourceSha256, id } = history;
if (
  freeze?.policy.mode !== 'local-1' ||
  id !== basename(dir) ||
  !freeze.membership[1].some(([work]) => work === id) ||
  (history.calibration?.round ?? 0) !== round - 1
)
  throw Error('Expected a matching frozen local work and preceding round.');
await checkFreeze(freeze);
const bytes = await readFile(join(dir, 'arrangement.json'));
const parentScoreSha256 = createHash('sha256').update(bytes).digest('hex');
const { comment, change, parentSha256 } = await load(file);
if (parentSha256 !== parentScoreSha256 || typeof comment !== 'string' || !comment.trim() || !change)
  throw Error('Supply the SHA256 of the reviewed arrangement, a singer comment, and a scoped change.');
const source = await load(join(dir, 'source.json'));
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { reviseArrangement, feedbackLabels } = await vite.ssrLoadModule('/src/lib/arrangementFeedback.ts');
  if (!Object.hasOwn(feedbackLabels, change.kind)) throw Error('Choose a workbench adjustment.');
  const { project } = reviseArrangement(JSON.parse(bytes), change);
  const target = join(dirname(dirname(dir)), 'r' + round, id);
  await publishScore(vite, target, source, project, {
    'source.json': source,
    'decision.json': {
      id,
      freeze,
      sourceSha256,
      calibration: { round, feedback: comment, change, parentScoreSha256 },
    },
  });
} finally {
  await vite.close();
}
