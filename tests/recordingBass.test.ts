import { expect, it } from 'vitest';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { recording } from './fixtures/vocalRecording';

function strumming(tempo = 84) {
  const p = recording(tempo);
  const bass = p.parts[2];
  bass.notes = p.chords.flatMap((c) =>
    [0, 1, 2, 3].map((i) => ({
      id: 'low-guitar-' + (c.start + i),
      start: c.start + i,
      duration: 0.875,
      midi: 48,
      velocity: 0.6,
      origin: 'transcribed' as const,
    })),
  );
  const analysis = p.source.analysis!;
  analysis.quality!.accompanimentBassVersion = 'accompaniment-low-voice-1';
  analysis.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: tempo,
    offsetSeconds: 0,
    bars: p.chords.map((c) => ({
      start: c.start,
      bass: structuredClone(bass.notes.filter((n) => c.start <= n.start && n.start < c.start + 4)),
      chords: [structuredClone(c)],
      pitches: Array.from({ length: 8 }, () => [48, 64, 69]),
    })),
  };
  return p;
}

it('shares the third, seventh and ninth on light strums when bass already has the fifth', () => {
  const p = strumming(78);
  const bars = p.source.analysis!.ensembleColours!.bars;
  const lead = p.parts[0];
  for (const n of lead.notes) n.midi = 60;
  for (const [i, bar] of bars.entries()) {
    p.chords[i] = { start: bar.start, duration: 4, symbol: 'Cm9', pitches: [48, 51, 55, 58, 62] };
    bar.chords = [structuredClone(p.chords[i])];
    bar.pitches = Array.from({ length: 8 }, () => [48, 51, 58, 62]);
    bar.strum = { version: 'strum-attacks-1', chroma: [100, 0, 32, 73, 0, 0, 0, 4, 0, 0, 63, 0],
      offsets: [0.5, 1.25, 1.75, 2.25, 2.75, 3.5] };
  }
  const options = recommendDraft(p, lead);
  const input = structuredClone(p);
  const render = (sectionUnison: boolean) => generateArrangementVersion(p, { ...options, sectionUnison }).project;
  const page = render(true);
  const row = (name: string) => page.parts.find(v => v.shortName === name)!.notes;
  const motif = (name: string) => row(name).filter(n => n.start >= 4 && n.start < 8).map(n => [n.start, n.midi]);
  expect(p).toEqual(input);
  expect(motif('S1').length).toBeGreaterThanOrEqual(3);
  expect(motif('S2')).toEqual(motif('S1'));
  expect(motif('B').some(n => n[1]! % 12 === 7)).toBe(true);
  const tones = new Set(page.parts.filter(v => ['S1', 'A', 'A1', 'T1'].includes(v.shortName))
    .flatMap(v => motif(v.shortName).map(n => n[1]! % 12)));
  expect(tones).toEqual(new Set([2, 3, 10]));
  expect(render(false).parts.flatMap(v => v.notes).some(n => n.id.startsWith('unison-'))).toBe(false);
});

it('keeps repeated bass pickups in the same register when making room for a baritone', () => {
  const source = strumming();
  for (const [i, bar] of source.source.analysis!.ensembleColours!.bars.entries()) {
    // No fifth: all four strokes are the same bass tone, including the anticipation.
    const root = i % 3 === 0 ? 47 : 48;
    source.chords[i].pitches = [root, root + 4, root + 9, root + 11];
    source.chords[i].symbol = root === 47 ? 'Bmaj13' : 'Cmaj13';
    bar.bass = source.parts[2].notes.filter(n => n.start >= bar.start && n.start < bar.start + 4);
    for (const n of bar.bass) n.midi = root;
    bar.chords = [structuredClone(source.chords[i])];
    bar.strum = { version: 'strum-attacks-1', chroma: [100, 0, 0, 0, 61, 0, 0, 0, 0, 38, 0, 41],
      offsets: [0, 0.75, 1.75, 2.5, 3.5] };
  }
  const options = recommendDraft(source, source.parts[0]);
  expect(options.ensemble).toMatchObject({ Solo: 1, S: 2, A: 2, T: 2, Bar: 1, B: 1, VP: 0 });
  const { project } = generateArrangementVersion(source, { ...options, transpose: 4 });
  expect(project.parts.find(p => p.shortName === 'Bar.')?.notes.length).toBeGreaterThan(0);
  const bass = project.parts.find(v => v.role === 'bass')!.notes.filter(n => n.start >= 3 && n.start < 8);
  expect(bass.map(n => n.start)).toEqual([3, 4, 5, 5.75, 7]);
  expect(bass.map(n => n.midi)).toEqual([51, 52, 52, 52, 52]);
});

it.each([
  [82, -2],
  [109, 3],
])('lets the bass answer an exposed repeated low string (%i BPM)', (tempo, transpose) => {
  const s = strumming(tempo);
  const before = structuredClone(s);
  const opts = { ...recommendDraft(s, s.parts[0], smallChoir), transpose };
  const p = generateArrangementVersion(s, opts).project;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  const first = bass.notes.filter((n) => n.start < 4);
  expect(first.map((n) => n.start)).toEqual([0, 1, 2, 3]);
  expect(first.map((n) => (n.midi! - transpose) % 12)).toEqual([0, 0, 7, 0]);
  expect(first[2]).toMatchObject({ origin: 'arranged' });
  expect(first[2].sourceRef).toBeUndefined();
  expect(s).toEqual(before);
  const old = generateArrangementVersion(s, { ...opts, recordingFeel: undefined }).project;
  expect(old.parts.find((v) => v.role === 'bass')!.notes.every((n) => (n.midi! - transpose) % 12 === 0)).toBe(
    true,
  );
});

it.each(['heard','single','shifted clock','malformed','edited'])('lets the bass take the lifted stroke only with a repeated supported guitar pattern (%s)', mode => {
  const s = strumming();
  const evidence=s.source.analysis!.ensembleColours!;
  for(const bar of evidence.bars) {
    if(mode==='single' && bar.start!==4)continue;
    bar.strum={version:'strum-attacks-1',chroma:[100,0,0,0,61,0,0,72,0,38,0,0],offsets:[0,.75,1.5,2.5,3.5]};
  }
  if(mode==='malformed') evidence.bars[1].strum!.offsets.push(3.75);
  if(mode==='edited') s.parts[2].notes[5].origin='manual';
  if(mode==='shifted clock')evidence.offsetSeconds+=.3;
  const before=structuredClone(s);
  const options=recommendDraft(s,s.parts[0],{...smallChoir,S:2,A:2,Solo:2});
  const result=generateArrangementVersion(s,options).project;
  const active=result.parts.find(v=>v.role==='bass')!.notes.filter(n=>n.start>=4&&n.start<8&&n.id.startsWith('pluck-b-'));
  expect(s).toEqual(before);
  if(mode!=='heard')return expect(active).toEqual([]);
  expect(active.map(n=>n.start)).toEqual([4,5,5.5,7]);
  expect(active.every(n=>!n.sourceRef && n.origin==='arranged')).toBe(true);
  const choir=result.parts.filter(v=>v.role==='harmony').flatMap(v=>v.notes.filter(n=>n.id.startsWith('section-chord-')&&n.start>=4&&n.start<8));
  expect([...new Set(choir.map(n=>n.start))].sort()).toEqual([4.75,6.5,7.5]);
});

it.each([-2, 0, 3])(
  'splits the opening strum under a sung phrase without doubling the upbeat (transpose %i)',
  (transpose) => {
    function firstBeat(mode: 'heard' | 'missing strike' | 'only root' | 'no lead' | 'unison') {
      const s = strumming(80);
      for (const bar of s.source.analysis!.ensembleColours!.bars) {
        bar.strum = {
          version: 'strum-attacks-1',
          chroma: [100, 0, 0, 0, 61, 0, 0, 72, 0, 38, 0, 0],
          offsets: [0, 0.5, 1.5, 2.5, 3.5],
        };
        if (bar.start !== 4) continue;
        if (mode === 'missing strike') bar.strum.offsets.shift();
        if (mode === 'only root') bar.pitches[0] = [48, 60, 72];
      }
      const lead = s.parts[0];
      if (mode === 'no lead') lead.notes = lead.notes.filter((n) => n.start !== 4);
      if (mode === 'unison') lead.notes.find((n) => n.start === 4)!.midi = 64;
      const before = structuredClone(s);
      const options = recommendDraft(s, lead, { ...smallChoir, S: 2, A: 2, Solo: 2 });
      const { project } = generateArrangementVersion(s, { ...options, transpose });
      expect(s).toEqual(before);
      const attacks = project.parts
        .filter((v) => v.role === 'harmony')
        .flatMap((v) => v.notes.filter((n) => n.start >= 4 && n.start < 5));
      expect(attacks.every((n) => n.origin === 'arranged' && !n.sourceRef)).toBe(true);
      const at = (beat: number) =>
        attacks
          .filter((n) => n.start === beat)
          .map((n) => (n.midi! - transpose) % 12)
          .sort();
      return [at(4), at(4.5)];
    }
    expect(firstBeat('heard')).toEqual([[4, 9], [7]]);
    expect(firstBeat('unison')).toEqual([[9], [4, 7]]);
    for (const mode of ['missing strike', 'only root', 'no lead'] as const) {
      expect(firstBeat(mode)).toEqual([[], [4, 7, 9]]);
    }
  },
);

it('keeps quiet bass echoes quiet when a separate passage has repeated strums', () => {
  const s = strumming();
  for (const n of s.parts[0].notes) if (n.start >= 24) n.midi! -= 5;
  for (const n of s.parts[2].notes) {
    if (n.start < 16) continue;
    n.id = 'bass-' + n.start;
    if (n.start % 4 === 2) n.start += 0.125;
  }
  for (const bar of s.source.analysis!.ensembleColours!.bars) {
    bar.bass = structuredClone(s.parts[2].notes.filter((n) => n.start >= bar.start && n.start < bar.start + 4));
  }
  const opts = recommendDraft(s, s.parts[0], smallChoir);
  expect(opts.recordingFeel).toBe('strummed');
  const bass = (options: typeof opts) =>
    generateArrangementVersion(s, options).project.parts.find((p) => p.role === 'bass')!.notes;
  const active = bass(opts);
  const plain = bass({ ...opts, recordingFeel: undefined });
  expect(active.some((n) => n.start < 16 && n.midi! % 12 === 7)).toBe(true);
  const quiet = (line: typeof active) => line.filter((n) => n.start >= 28).map((n) => n.start);
  expect(quiet(active)).toEqual(quiet(plain));
});

it.each(['kick', 'no kick', 'no breath', 'short after snap', 'revised', 'manual', 'next hit', 'late', 'guide only'])(
  'rearticulates a returning bass after a breath only with a local stroke: %s', (mode) => {
    const s = strumming(80);
    const bass = s.parts[2];
    for (const n of s.parts[0].notes) if (n.start >= 24) n.midi! -= 5;
    for (const n of bass.notes) if (n.start >= 20) n.id = 'bass-' + n.start;
    const prior = bass.notes.find((n) => n.start === 29)!;
    const arrival = bass.notes.find((n) => n.start === 30)!;
    if (mode !== 'no breath') prior.duration = 0.5;
    if (mode === 'short after snap') prior.duration = 0.625;
    arrival.start += mode === 'next hit' ? -0.0625 : mode === 'late' ? 0.125 : 0.0625;
    for (const bar of s.source.analysis!.ensembleColours!.bars) {
      bar.bass = structuredClone(bass.notes.filter((n) => n.start >= bar.start && n.start < bar.start + 4));
    }
    const hit = s.parts[3].notes.find((n) => n.start === 30)!;
    if (mode === 'manual') hit.origin = 'manual';
    if (mode === 'revised') prior.duration = 0.4375;
    if (mode === 'no kick') hit.midi = 38;
    if (mode === 'guide only') s.parts[3].muted = true;
    const o = recommendDraft(s, s.parts[0], smallChoir);
    const p = generateArrangementVersion(s, o).project;
    const answer = p.parts.find((v) => v.role === 'bass')!.notes.filter((n) => Math.abs(n.start - 30) <= 0.125);
    expect(answer.map((n) => n.start)).toEqual(mode === 'kick' ? [30] : []);
  },
);

it('keeps the repeated pedal under its fifth if the section can sing both low notes', () => {
  const s = strumming();
  const opts = { ...recommendDraft(s, s.parts[0], smallChoir), transpose: 5 };
  const p = generateArrangementVersion(s, opts).project;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  expect(bass.notes.slice(0, 4).map((n) => n.midi)).toEqual([41, 41, 48, 41]);
});

it.each(['manual', 'stale', 'held bass', 'inversion', 'no fifth', 'different meter'])(
  'protects the low line: %s',
  (kind) => {
    const s = strumming();
    const opts = recommendDraft(s, s.parts[0], smallChoir);
    const a = s.source.analysis!;
    if (kind === 'manual') s.parts[2].roleSource = 'manual';
    if (kind === 'stale') a.rhythm!.offsetSeconds += 0.3;
    if (kind === 'held bass') for (const n of s.parts[2].notes) n.id = 'bass-' + n.start;
    if (kind === 'different meter') s.timeSignature = [2, 2];
    if (kind === 'inversion' || kind === 'no fifth') {
      for (const [i, chord] of s.chords.entries()) {
        if (kind === 'inversion') chord.symbol = 'C6/E';
        else chord.pitches = [48, 52, 57];
        a.ensembleColours!.bars[i].chords = [structuredClone(chord)];
      }
    }
    const draft = generateArrangementVersion(s, opts).project;
    expect(draft.parts.find((v) => v.role === 'bass')!.notes.every((n) => n.midi! % 12 === 0)).toBe(true);
  },
);
