// Create a local sibling of an exported listening page, keeping its media URLs
// and its original version-switching/position logic. Never modify the input.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const [input, output] = process.argv.slice(2);
if (!input || !output || resolve(input) === resolve(output) || dirname(resolve(input)) !== dirname(resolve(output)))
  throw new Error('Usage: npm run review:controls -- <path/index.html> <path/new-file.html> (distinct files in the same directory)');
const original = await readFile(input, 'utf8');
const end = /<\/body\s*>/i.test(original) ? /<\/body\s*>/i : /<\/html\s*>/i;
if (!/\bid=["']versions["']/.test(original) || !end.test(original))
  throw new Error('Expected a listening page with a #versions button group.');
const root = fileURLToPath(new URL('../', import.meta.url));
const compiled = await build({ root, configFile: false, plugins: [react()], logLevel: 'error',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { write: false, lib: { entry: resolve(root, 'review/portableVersions.tsx'), formats: ['iife'], name: 'CoroListening' } },
});
const files = (Array.isArray(compiled) ? compiled : [compiled]).flatMap(result => result.output);
const script = files.find(file => file.type === 'chunk' && file.isEntry)?.code;
const css = files.find(file => file.type === 'asset' && file.fileName.endsWith('.css'))?.source;
if (!script || typeof css !== 'string') throw new Error('The listening control did not build.');
const license = await readFile(resolve(root, 'public/licenses/React-Bits.txt'), 'utf8');
const enhancement = `<style>${css}</style>\n<!--\n${license}\n-->\n<script>${script.replace(/<\/script/gi, '<\\/script')}</script>`;
await writeFile(output, original.replace(end, tag => `${enhancement}${tag}`), { flag: 'wx' });
console.log(`Created ${resolve(output)}; the original page and audio files were not modified.`);
