import { describe, expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { inspectArrangement } from '../src/lib/arrange';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion, musicalContent } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { voiceDividedVowels, writeRecordingParts } from '../src/lib/recordingParts';
import { spreadUnderMelody } from '../src/lib/recordingVoicing';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const profile = { ...smallChoir, S: 2, A: 2, Solo: 2, VP: 1 } as const;
const arrange = (source: ScoreProject, transpose = 0) => generateArrangementVersion(source, {
  ...recommendDraft(source, source.parts[0], profile), transpose,
}).project;
const choir = (p: ScoreProject) => p.parts.filter(v => v.role === 'harmony').flatMap(v => v.notes);

it('gives split treble replies room without adding another inner attack on each offbeat', () => {
  const source = recording();
  source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
  const options = recommendDraft(source, source.parts[0], { ...smallChoir, S: 2, VP: 1 });
  const p = generateArrangementVersion(source, options).project;
  expect(p.parts.some((v) => v.id === 'voice-s2')).toBe(true);
  const bars = choir(p)
    .filter((n) => n.vocalTask === 'inner-pulse')
    .map((n) => Math.floor(n.start / 4));
  expect(bars.length).toBeGreaterThan(0);
  expect(new Set(bars).size).toBe(bars.length);
  expect(p.parts.find((v) => v.role === 'percussion')!.notes.length).toBeGreaterThan(0);
  expect(validateProject(p)).toEqual([]);
});

it('reports crossings of the seated choir, not the isolated pair of new staves', () => {
  const source = recording();
  for (const note of source.parts[0].notes) note.midi = note.midi! - 1;
  for (const chord of source.chords) chord.pitches = [60, 64, 67, 69, 71];
  const p = arrange(source);
  const crossings = (warnings: string[]) => warnings.filter(w => w.includes('处声部交叉'));
  const actual = crossings(inspectArrangement(p).warnings);
  expect(actual).toHaveLength(1);
  expect(crossings(p.arrangement!.report.warnings)).toEqual(actual);
});

it('carries a common vowel through the chord change but respects the breath and the next consonant', () => {
  const p = arrange(recording());
  delete p.source.analysis!.quality!.syllableVersion;
  const alto = p.parts.find(v => v.id === 'voice-a')!;
  const tone = (start: number, duration: number, lyric?: string): NoteEvent => ({
    id: 'groove-a-' + start, start, duration, midi: 64, velocity: .5, origin: 'arranged', lyric,
  });
  alto.notes = [tone(2, 2, 'oo'), tone(4, 1), tone(5.5, 1), tone(6.5, 1, 'dm')];
  p.parts = [alto];
  voiceDividedVowels(p);
  expect(alto.notes).toEqual([tone(2, 3, 'oo'), tone(5.5, 1), tone(6.5, 1, 'dm')]);
});

it('keeps neighbouring vowels in the same register on a locked replay', () => {
  const s = recording();
  const p = arrange(s);
  const v = p.parts.find(part => part.id === 'voice-s')!;
  const note = v.notes.find(n => n.start >= 8 && n.start < 12)!;
  note.origin = 'manual';
  note.lyric = 'stay';
  p.arrangement!.locks = [{first: 3, last: 3}];
  const before = structuredClone(p);
  const next = generateArrangementVersion(s, p.arrangement!.options, p);
  expect(p).toEqual(before);
  expect(next.project.parts.find(part => part.id === v.id)!.notes).toContainEqual(note);
  expect(musicalContent(next.project)).toEqual(musicalContent(before));
  expect(next.identical).toBe(true);
});

it('trades an octave double for the missing chord tone, not the recorded reply', () => {
  const [reply, alto, tenor] = [72, 64, 60].map((midi, i) => ({
    id: 'n' + i, midi, start: 0, duration: 2, velocity: .6,
  }));
  const part = recording().parts[1];
  const rows = [alto, tenor].map((n, i) => ({
    n, i: i+1, part, choices: [[64, 67], [60, 64]][i],
    peers: [reply, alto, tenor].map((note, index) => ({ note, index })).filter(p => p.note !== n),
    sustained: true,
  }));
  spreadUnderMelody(rows, new Set(), t => t);
  expect([reply.midi, alto.midi, tenor.midi]).toEqual([72, 67, 64]);
});

it('moves the entire supporting chord under a held lead without disturbing a locked line or a failed group', () => {
  const [solo, soprano, alto, tenor] = [72, 72, 67, 64].map((midi, i) => ({
    id: 'n' + i, midi, start: 0, duration: 2, velocity: .6,
  }));
  const notes = [soprano, alto, tenor];
  const sample = recording().parts[0];
  const rows = notes.map((n, i) => ({
    n, i, part: { ...sample, id: ['voice-s', 'voice-a', 'voice-t'][i], notes: [n] },
    choices: [[67, 71, 72], [64, 67], [60, 64]][i],
    peers: [{ note: solo, index: -1 }, ...notes.map((note, index) => ({ note, index })).filter(p => p.index !== i)],
  }));
  const original = structuredClone([solo, ...notes]);
  spreadUnderMelody(rows.slice(0, 2).map(e => ({ ...e, choices: [67] })), new Set([solo]), t => t);
  expect(tenor).toEqual(original[3]);
  soprano.midi = 72;
  spreadUnderMelody(rows.map(e => e.i === 2 ? { ...e, choices: [70] } : e), new Set([solo]), t => t);
  expect([solo, ...notes]).toEqual(original);
  spreadUnderMelody(rows, new Set([solo]), t => t);
  expect([solo, ...notes]).toEqual(original.map((n, i) => ({ ...n, midi: [72, 67, 64, 60][i] })));
});

describe('upper turns over a moving lead', () => {
  it.each(['free', 'linked', 'manual', 'locked', 'range', 'stale', 'partial'])(
    'keeps a shared sung entrance with one singer and never doubles it an octave lower: %s', mode => {
      const source = recording();
      const a = source.source.analysis!, lead = source.parts[0];
      a.quality!.syllableVersion = 'vocal-syllables-1';
      const notes = [74, 77, 77, 76].map((midi, i) => ({ id: 'sung-' + i, midi, start: 8 + i / 2,
        duration: .5, sourceStartMs: 4800 + i * 300, sourceEndMs: 5100 + i * 300,
        supportFrames: 6, independentFrames: 4 }));
      const sung = notes.slice(1, 3).map(n => ({ ...n, pairedFrames: 3 }));
      sung[1].duration = .75;
      a.independentVocals!.upperTurns = [{ notes, anchors: structuredClone(lead.notes.slice(6, 9)), backingAnchors: [] }];
      a.independentVocals!.phrases.push({ branch: 'lead', kind: 'duet', notes: sung,
        anchors: structuredClone(lead.notes.slice(7, 9)), backingAnchors: [] });
      const p = arrange(source);
      p.parts.forEach(part => { if (part.role === 'harmony') part.notes = []; });
      const [high, low] = p.parts.filter(v => v.id.startsWith('voice-s'));
      low.notes = sung.map((n, i) => ({ id: 'cue-' + i, sourceRef: n.id, start: n.start, duration: n.duration,
        midi: n.midi - 12, velocity: .55, origin: 'arranged', vocalTask: 'recorded-harmony' }));
      if (mode === 'manual') low.notes[0].origin = 'manual';
      if (mode === 'linked') low.notes[0].tieTo = low.notes[1].id;
      if (mode === 'range') high.range = [60, 76];
      if (mode === 'stale') sung[1].sourceEndMs -= 20;
      if (mode === 'partial') low.notes.pop();
      const before = structuredClone(low.notes);
      const original = structuredClone(source);
      writeRecordingParts(source, p, mode === 'locked' ? [{start: 9, end: 10}] : []);
      expect(source).toEqual(original);
      if (mode !== 'free') {
        expect(choir(p)).toEqual(before);
        return;
      }
      expect(low.notes).toHaveLength(0);
      expect(high.notes.map(n => [n.midi, n.start, n.duration, n.sourceRef])).toEqual([
        [74, 8, .5, undefined], [77, 8.5, .5, 'sung-1'], [77, 9, .75, 'sung-2'], [76, 9.75, .25, undefined],
      ]);
      expect(choir(p)).toEqual(high.notes);
    },
  );

  it.each(['clear', 'manual', 'guide-rest', 'shifted', 'stale-pitch', 'range', 'harmonic', 'locked', 'short'])
  ('keeps an entire answer together and retires it on a stale source: %s', mode => {
    const source = recording();
    const a = source.source.analysis!, [lead, guide] = source.parts;
    a.quality!.syllableVersion = 'vocal-syllables-1';
    const notes = [76, 74, 72].map((midi, i) => ({id: 'high-'+i, midi, start: 8+i*.5, duration:.5,
      sourceStartMs:4800+i*300, sourceEndMs:5100+i*300, supportFrames:5, independentFrames:4}));
    a.independentVocals!.upperTurns = [{notes, anchors: structuredClone(lead.notes.slice(6,9)), backingAnchors:[]}];
    if (mode === 'manual') lead.notes[6].origin = 'manual';
    if (mode === 'guide-rest') guide.notes.push({...guide.notes[0], id:'new', start:8});
    if (mode === 'shifted') a.independentVocals!.offsetSeconds += .4;
    if (mode === 'stale-pitch') lead.notes[6].midi!++;
    if (mode === 'harmonic') notes[0].independentFrames = notes[1].independentFrames = 0;
    if (mode === 'short') notes[1].sourceEndMs -= 260;
    const p = arrange(source, mode === 'range' ? 5 : 0);
    p.parts.forEach(v => { if (v.role === 'harmony') v.notes = []; });
    writeRecordingParts(source, p, mode === 'locked' ? [{start: 8.5, end: 9}] : []);
    if (mode !== 'clear') {
      expect(choir(p)).toEqual([]);
      return;
    }
    const out = p.parts.find(v => v.role === 'harmony' && v.notes.length)!;
    expect(out.notes.map(n => n.midi)).toEqual([76,74,72]);
    expect(out.notes.every(n => n.vocalTask === 'upper-answer' && !n.sourceRef)).toBe(true);
  });
});

function withPickup() {
  const p = recording();
  const [lead, guide, bass, kit] = p.parts;
  const line = (id: string, start: number, midi: number): NoteEvent => ({
    id, start, midi, duration: .5, origin: 'transcribed', velocity: .67,
  });
  lead.notes = lead.notes.filter(n => n.start >= 16);
  guide.notes = Array.from({length: 16}, (_, i) => line('guide-' + i, i/2, i%8 < 4 ? 60 : 55));
  p.source.analysis!.independentVocals!.phrases = [];
  p.chords = p.chords.filter(c => c.start >= 8);
  bass.notes = bass.notes.filter(n => n.start >= 8);
  kit.notes = kit.notes.filter(n => n.start >= 8 || n.midi === 38);
  const notes = [72,74,67,72,72,74,67,72].map((m,i) => line('figure-' + i, 8 + i*.75, m));
  p.parts.push({...guide, id:'vocal-opening', sourceId:undefined, notes});
  Object.assign(p.source.analysis!.quality!, {syllableVersion:'vocal-syllables-1', openingNotes:notes.length});
  return p;
}

describe('Scoring the voice and the band from a recording', () => {
  it.each([[94, 0], [122, 2]])('keeps a supported chord ringing over a moving bass at %s BPM (%s)', (tempo, shift) => {
    const s = recording(tempo), [lead, , bass] = s.parts;
    const a = s.source.analysis!;
    a.quality!.syllableVersion = 'vocal-syllables-1';
    a.independentVocals!.phrases = [];
    lead.notes = s.chords.flatMap(c => [62, 64, 67, 69, 67, 64, 62].map((midi,i) => ({
      ...lead.notes[1], id: 'word-'+c.start+'-'+i, midi, start: c.start+i/2, duration: .5,
    })));
    const plain = arrange(s, shift);
    const bars = s.chords.map(c => ({
      start: c.start, chords: [structuredClone(c)],
      bass: structuredClone(bass.notes.filter(n => n.start>=c.start && n.start<c.start+4)),
      pitches: Array.from({length:8}, () => [60, 64, 67, 69]),
    }));
    a.ensembleColours = { version:'ensemble-colours-1', partId:bass.id, bpm:tempo, offsetSeconds:0, bars };
    const saved = structuredClone(s);
    const woven = arrange(s, shift);
    const late = (p: ScoreProject) => bars.filter(({start}) => {
      const sounding = choir(p).filter(n => n.start <= start+2.75 && n.start+n.duration > start+2.75);
      return new Set(sounding.map(n => n.midi! % 12)).size >= 3;
    }).length;
    expect(late(woven)).toBeGreaterThan(late(plain));
    expect(choir(woven).some(n => n.vocalTask === 'inner-pulse' && n.start%4===1.5)).toBe(true);
    expect(woven.parts.filter(p => p.role !== 'harmony')).toEqual(plain.parts.filter(p => p.role !== 'harmony'));
    expect(validateProject(woven)).toEqual([]);
    expect(s).toEqual(saved);
    a.ensembleColours.offsetSeconds += .1;
    expect(musicalContent(arrange(s, shift))).toBe(musicalContent(plain));
  });

  it.each(['heard','clock','pitch','human','lyric','chord','bass','missing'])('composes before an exposed loop only with current evidence: %s', mode => {
    const source = withPickup();
    const backing = source.parts[1];
    const analysis = source.source.analysis!;
    analysis.openingTexture = {
      version:'exposed-loop-1', start:0, end:8, backingPartId:backing.id, bpm:source.tempo,
      backing:structuredClone(backing.notes), offsetSeconds:0, attacks:[.5,1.5,2.5,3.5,4.5,5.5,6.5,7.5],
      leadShare:.03, pitchedShare:.34, repeatDistance:1.5, contrast:5,
    };
    if(mode==='clock') analysis.openingTexture.offsetSeconds = .25;
    if(mode==='pitch') backing.notes[2].midi!++;
    if(mode==='human') analysis.openingTexture.leadShare = .8;
    if(mode==='lyric') backing.notes[3].lyric = 'wait';
    if(mode==='chord') source.chords.unshift({...source.chords[0],start:0});
    if(mode==='bass') source.parts[2].notes.unshift({...source.parts[2].notes[0],id:'extra',start:4});
    if(mode==='missing') delete analysis.openingTexture;
    const original=structuredClone(source);
    const result=arrange(source);
    expect(source).toEqual(original);
    const bloom=choir(result).filter(n=>n.id.startsWith('bloom-'));
    if(mode!=='heard') {expect(bloom).toHaveLength(0);return;}
    expect(bloom.length).toBeGreaterThan(6);
    expect(bloom.every(n=>n.origin==='arranged' && !n.sourceRef && n.start+n.duration<=8)).toBe(true);
    expect(result.parts.filter(p=>p.role==='lead').flatMap(p=>p.notes).some(n=>n.start<8)).toBe(false);
    expect(choir(result).filter(n=>n.id.startsWith('opening-')).map(n=>n.sourceRef)).toEqual(source.parts[4].notes.map(n=>n.id));
    expect(validateProject(result)).toEqual([]);
  });

  it.each([96, 108, 148])('fits two clipped plucks into a single bass voice at %s BPM', tempo => {
    const source = recording(tempo);
    source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    const bass = source.parts[2];
    bass.notes.splice(0, 1, ...[0, .5].map((start, i) => ({ ...bass.notes[0], id:'pair'+i, start, duration:.125 })));
    const kit = source.parts[3];
    kit.notes.splice(1, 0, {...kit.notes[0], id:'answer', start:.5});
    const before = structuredClone(source);
    const [a, b] = arrange(source, 2).parts.find(v => v.role === 'bass')!.notes;
    expect([a.start, b.start]).toEqual([0, .5]);
    expect(a.midi).toBe(b.midi);
    expect(a.duration*60/tempo).toBeGreaterThanOrEqual(.17);
    expect(a.duration).toBe(tempo < 120 ? .375 : .5);
    expect(source).toEqual(before);
  });

  it('detaches a repeated bass response only under a singer with a measured kick and backbeat', () => {
    const source = recording();
    source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    const [, , bass, kit] = source.parts;
    for (const n of bass.notes) n.duration = n.start % 4 ? 2 : 1.5;
    kit.notes = kit.notes.filter(n => n.start !== 4);
    bass.notes[4].origin = 'manual';
    bass.notes[6].slurTo = bass.notes[7].id;
    const before = structuredClone(source);
    const p = arrange(source, 2);
    const line = p.parts.find(v => v.role === 'bass')!.notes;
    expect(line.map(n => n.start)).toEqual(bass.notes.map(n => n.start));
    expect(line.every((n, i) => (n.midi! - 2 - bass.notes[i].midi!) % 12 === 0)).toBe(true);
    expect(line.slice(0, 2).map(n => n.duration)).toEqual([1.25, 1.5]);
    expect(line.slice(2, 8).map(n => n.duration)).toEqual([1.5, 2, 1.5, 2, 1.5, 2]);
    expect(source).toEqual(before);
    line[0].duration = 1;
    p.arrangement!.locks = [{first:1,last:1}];
    const again = generateArrangementVersion(source,p.arrangement!.options,p).project;
    expect(again.parts.find(v => v.role === 'bass')!.notes[0]).toEqual(line[0]);
  });

  it.each(['free', 'linked', 'manual', 'source', 'locked', 'no room'])('gives a recorded answer space before a tenor pickup (%s)', state => {
    const source = recording();
    source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    const p = arrange(source);
    p.parts.forEach(part => { part.notes = []; });
    const tenor = p.parts.find(part => part.id === 'voice-t')!;
    const alto = p.parts.find(part => part.id === 'voice-a2')!;
    const tone: NoteEvent = { id: 'groove-t-2', start: 24, duration: state === 'no room' ? 1 : 4,
      midi: 55, velocity: .6, origin: state === 'manual' ? 'manual' : 'arranged' };
    tenor.notes = [tone];
    if (state === 'linked') tenor.notes.unshift({...tone, id:'entry', start:23, duration:1, tieTo:tone.id});
    if (state === 'source') tone.sourceRef = 'written';
    alto.notes = [{ ...tone, id: 'answer', midi: 56, sourceRef: 'voice', duration: 1,
      vocalTask: 'recorded-harmony', origin: 'arranged' }];
    const frozen = structuredClone(alto.notes);
    writeRecordingParts(source, p, state === 'locked' ? [{start: 24, end: 26}] : []);
    expect(alto.notes).toEqual(frozen);
    const result = tenor.notes.find(n => n.id === tone.id)!;
    if (state === 'free') {
      expect(result).toMatchObject({ start:25, midi:55, duration:.5 });
      expect(tenor.notes[1]).toMatchObject({ start:25.5, vocalTask:'inner-pulse' });
    } else expect(result).toMatchObject({ start:24, midi:55, duration:tone.duration });
  });

  it('revoices a generated return above a high reply without altering the measured line', () => {
    const source = recording();
    source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    const p = arrange(source);
    p.parts.forEach(part => { part.notes = []; });
    const [first, second] = p.parts.filter(part => part.id.startsWith('voice-s'));
    const tone: NoteEvent = { id:'groove-s-answer-at-8-1-return', midi:64, start:19, duration:3,
      velocity:.5, lyric:'oo', origin:'arranged' };
    first.notes = [tone];
    second.notes = [{...tone, id:'second', start:20, midi:69, duration:1, sourceRef:'sung', vocalTask:'recorded-harmony'}];
    const reply = structuredClone(second.notes);
    writeRecordingParts(source, p);
    expect(first.notes).toHaveLength(1);
    expect(first.notes[0]).toMatchObject({ start:19, duration:3, midi:72 });
    expect(second.notes).toEqual(reply);
  });
  it('keeps each high entrance in one part, uses measured pickups, and never invents a chord before the bass', () => {
    const source = withPickup();
    const before = structuredClone(source);
    const p = arrange(source, 2);
    expect(source).toEqual(before);
    expect(validateProject(p)).toEqual([]);
    const line = choir(p).filter(n => n.vocalTask === 'recorded-harmony');
    expect(line.map(n => [n.sourceRef, n.midi, n.start, n.duration])).toEqual(
      source.parts.at(-1)!.notes.map(n => [n.id, n.midi!+2, n.start, n.duration]));
    const pickup = choir(p).filter(n => n.start < 8);
    expect(pickup.map(n => n.start).sort((a,b) => a-b)).toEqual([1.5,3.5,5.5,7.5]);
    expect(pickup.every(n => !n.sourceRef && n.vocalTask === 'inner-pulse')).toBe(true);
    expect(p.chords.every(c => c.start >= 8)).toBe(true);
    expect(p.parts.find(v => v.role === 'bass')!.notes[0].start).toBe(8);
    const again = generateArrangementVersion(source, p.arrangement!.options, p).project;
    expect(musicalContent(again)).toEqual(musicalContent(p));
  });

  it('answers the opening only on heard beats and retires the answer on a changed guide or clock', () => {
    const source = withPickup();
    const [, backing, , , opening] = source.parts;
    const starts = [8.5, 9.5, 10.5, 12.5, 13.5, 14.5];
    const pulses = starts.map((start, i) => ({ start, sourceStartMs: Math.round(start * 60000 / source.tempo),
      distance: 3, accent: i % 2 === 0 }));
    source.source.analysis!.openingRhythm = { version: 'opening-rhythm-1', until: 16,
      backingPartId: backing.id, bpm: source.tempo, offsetSeconds: 0,
      opening: structuredClone(opening.notes), backing: structuredClone(backing.notes), pulses };
    const answer = () => choir(arrange(source)).filter(n => n.vocalDelivery === 'spoken');
    const events = answer();
    expect(events.map(n => n.start)).toEqual(starts);
    expect(events.every(n => !n.sourceRef && n.vocalTask === 'inner-pulse')).toBe(true);
    const draft = arrange(source);
    expect(validateProject(draft)).toEqual([]);
    const second = draft.parts.find(v => v.id === 'voice-s2')!;
    expect(second.notes.filter(n => n.start < 16)).toEqual(events);
    const edited = second.notes[2];
    edited.origin = 'manual';
    edited.lyric = 'hm';
    draft.arrangement!.locks = [{first:3, last:3}];
    const again = generateArrangementVersion(source, draft.arrangement!.options, draft).project;
    expect(again.parts.find(v => v.id === second.id)!.notes).toContainEqual(edited);
    backing.notes[3].origin = 'manual';
    expect(answer()).toEqual([]);
    backing.notes[3].origin = 'transcribed';
    pulses[1].sourceStartMs += 200;
    expect(answer()).toEqual([]);
    pulses[1].sourceStartMs -= 200;
    backing.notes[3].midi = 52;
    expect(answer()).toEqual([]);
  });

  it('lets the free singer answer a spoken count-in without claiming new melody notes', () => {
    const source = withPickup();
    const [lead, backing, , , opening] = source.parts;
    for (const n of lead.notes.slice(0, 2)) n.vocalDelivery = 'spoken';
    const pulses = [8.5, 9.5, 10.5, 11.5, 12.5, 14.5, 15.5].map((start, i) => ({
      start, sourceStartMs: Math.round(start * 60000 / source.tempo), distance: 3, accent: i % 2 === 0,
    }));
    source.source.analysis!.openingRhythm = { version: 'opening-rhythm-1', until: 16,
      backingPartId: backing.id, bpm: source.tempo, offsetSeconds: 0,
      opening: structuredClone(opening.notes), backing: structuredClone(backing.notes), pulses };
    const initial = structuredClone(source);
    const draft = arrange(source, -2);
    const part = draft.parts.find(p => p.notes.some(n => n.vocalTask === 'opening-call'))!;
    expect(part?.role).toBe('lead');
    const calls = part.notes.filter(n => n.vocalTask === 'opening-call');
    expect(calls.map(n => n.start)).toEqual(pulses.map(n => n.start));
    expect(calls.every(n => !n.sourceRef && n.vocalDelivery === 'spoken' && n.origin === 'arranged')).toBe(true);
    expect(part.notes.some(n => n.start === 16)).toBe(false);
    expect(choir(draft).some(n => n.vocalDelivery === 'spoken' && n.start < 16)).toBe(false);
    expect(source).toEqual(initial);
    expect(validateProject(draft)).toEqual([]);
    const again = generateArrangementVersion(source, draft.arrangement!.options, draft).project;
    expect(musicalContent(again)).toBe(musicalContent(draft));
    calls[0].lyric = 'ha';
    draft.arrangement!.locks = [{ first: 3, last: 3 }];
    const locked = generateArrangementVersion(source, draft.arrangement!.options, draft).project;
    expect(locked.parts.find(v => v.id === part.id)!.notes).toContainEqual(calls[0]);
    pulses[1].sourceStartMs += 200;
    expect(arrange(source).parts.flatMap(v => v.notes).some(n => n.vocalTask === 'opening-call')).toBe(false);
  });

  it.each(['old', 'edit', 'link', 'range', 'no bass'] as const)('leaves the complete figure on the source when it cannot be seated (%s)', mode => {
    const source = withPickup();
    const intro = source.parts.at(-1)!.notes;
    if (mode === 'old') delete source.source.analysis!.quality!.syllableVersion;
    if (mode === 'edit') intro[2].origin = 'manual';
    if (mode === 'link') intro[1].slurTo = intro[3].id;
    if (mode === 'no bass') source.parts[2].notes = [];
    const p = arrange(source, mode === 'range' ? 5 : 0);
    expect(choir(p).some(n => intro.some(m => n.sourceRef === m.id))).toBe(false);
    expect(intro).toHaveLength(8);
  });

  it('honours an accepted inner part, confines extra attacks to real pulses, and refreshes the inspection', () => {
    const source = withPickup();
    const p = arrange(source);
    const groove = new Set(source.parts.slice(2,4).flatMap(v => v.notes.map(n => n.start)));
    const replies = choir(p).filter(n => n.start >= 16 && n.vocalTask === 'inner-pulse');
    expect(replies.length).toBeGreaterThan(0);
    expect(replies.every(n => groove.has(n.start))).toBe(true);
    const part = p.parts.find(v => v.id === 'voice-t')!;
    const note = part.notes.find(n => n.start >= 16)!;
    note.lyric = 'mine';
    note.origin = 'manual';
    const bar = Math.floor(note.start / 4) + 1;
    p.arrangement!.locks = [{first:bar, last:bar}];
    const again = generateArrangementVersion(source, p.arrangement!.options, p).project;
    expect(again.parts.find(v => v.id === part.id)!.notes).toContainEqual(note);
    expect(again.arrangement!.report.breathing).toEqual(inspectArrangement(again).breathing);
    expect(validateProject(again)).toEqual([]);
  });
});
