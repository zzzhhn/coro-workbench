import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';

it('publishes the uncut recommended choir from a completed job without packaging its media or replacing a prior draft', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'coro-pop-'));
  const run = (src: string, output: string) => execFileSync(process.execPath,
    ['scripts/pop-audition.mjs', src, output], { stdio:'pipe' });
  try {
    const source = createDemoProject();
    const audio = { url:'/api/audio/'+'a'.repeat(32)+'/original.wav', name:'local.wav', duration:40, offsetSeconds:0 };
    const file = join(tmp, 'job.json'), dir = join(tmp, 'audition');
    const raw = JSON.stringify({ status:'complete', project:{ ...source, originalAudio:audio } });
    writeFileSync(file, raw); run(file, dir);
    const zip = unzipSync(readFileSync(join(dir, 'score.coro')));
    expect(Object.keys(zip)).toEqual(['manifest.json']);
    const { workspace:w } = JSON.parse(strFromU8(zip['manifest.json']));
    expect(w.source.parts).toEqual(source.parts);
    expect(w.arrangement.parts.map((p: {id:string}) => p.id)).toEqual(['solo','voice-s','voice-a','voice-t','voice-b']);
    expect(w.arrangement.measures).toBe(source.measures);
    expect(w.arrangement.arrangement.options.policy).toBe('local-1');
    expect(w.source.originalAudio).toBeUndefined(); expect(w.arrangement.originalAudio).toBeUndefined();
    expect(readFileSync(file,'utf8')).toBe(raw);
    expect(() => run(file, dir)).toThrow(/overwrite/);
    const arrangement = join(dir, 'arrangement.json');
    expect(() => run(arrangement, join(tmp,'second'))).toThrow(/already an arrangement/);
  } finally { rmSync(tmp,{ recursive:true, force:true }); }
}, 30000);
