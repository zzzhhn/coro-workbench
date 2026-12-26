// Explicit, local preparation step. No access to the project library or network.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const { values } = parseArgs({
  options: {
    recording: { type: 'string' },
    score: { type: 'string' },
    part: { type: 'string' },
    out: { type: 'string' },
  },
});
if (!values.recording || !values.score || !values.part || !values.out) {
  throw Error(
    '用法：node scripts/recording-guide.mjs --recording 录音底稿.json --score 原谱.json --part 人声谱表ID --out 新底稿.json',
  );
}
const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  const { guidedRecording } = await vite.ssrLoadModule('/scripts/guidedRecording.ts');
  const audio = readFileSync(values.recording);
  const sheet = readFileSync(values.score);
  const { draft, report } = guidedRecording(JSON.parse(audio), JSON.parse(sheet), values.part);
  const json = JSON.stringify(draft);
  writeFileSync(values.out, json, { flag: 'wx', mode: 0o600 });
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  console.log(
    JSON.stringify({
      scoreGuided: true,
      recording: sha(audio),
      score: sha(sheet),
      output: sha(json),
      ...report,
    }),
  );
} finally {
  await vite.close();
}
