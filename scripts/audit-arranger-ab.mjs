// A/B one arranger option on a saved workspace, offline.
//
//   node scripts/audit-arranger-ab.mjs ws.json out.json '{"sopranoEnsemble":"choir"}'
//
// Reads the project's own arrangement options and overrides only the keys you
// pass, so the comparison changes one variable: the same Solo, chords, tempo
// and sections.
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';

const server = await createServer({ server: { middlewareMode: true }, logLevel: 'error' });
try {
  const { arrangeForVoices } = await server.ssrLoadModule('/src/lib/arrange.ts');
  const workspace = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const saved = workspace.arrangement?.arrangement ?? workspace.arrangement;
  const override = process.argv[4] ? JSON.parse(process.argv[4]) : {};
  const project = arrangeForVoices(workspace.source, { ...saved.options, ...override });
  writeFileSync(process.argv[3], JSON.stringify({ ws: { arrangement: project } }));
  console.log(JSON.stringify({
    parts: Object.fromEntries(project.parts.map(part => [part.id, part.notes.length])),
    warnings: project.arrangement?.report?.warnings,
  }));
} finally {
  await server.close();
}
