import { describe, expect, it } from 'vitest';
import abcjs from 'abcjs';
import { parseMidi } from 'midi-file';
import { createBlankProject, createDemoProject } from '../src/lib/demo';
import { fromMusicXml, toAbc, toMidi, toMusicXml, validateProject } from '../src/lib/music';
import { sampleRequests } from '../src/lib/audio';
import { describeScore, phrasePlan } from '../src/lib/arrangementBrief';
import { ensembleSoprano } from '../src/lib/ensembleSoprano';
import { sourceWindowNotes } from '../src/lib/pitchReview';
import { upperMelody } from '../src/lib/arrangementAdvisor';
import { arrangeForVoices, inferChords, inferKey, inspectArrangement } from '../src/lib/arrange';
import { modifyNote, setVocalDelivery } from '../src/lib/editor';
import type { ArrangementOptions, NoteEvent } from '../src/lib/types';

function mixed() {
  const p = createBlankProject();
  p.key = 'D';
  p.measures = 1;
  Object.assign(p.parts[0], {name: 'Vocal', instrument: 'choir_aahs', program: 52, range: [55, 75]});
  p.parts[0].notes = [
    {id:'first', start:0, duration:.5, midi:73, velocity:.75, lyric:'la'},
    {id:'talk', start:.5, duration:.5, midi:38, velocity:.7, lyric:'hey', vocalDelivery:'spoken'},
    {id:'count', start:1, duration:1, midi:84, velocity:.7, lyric:'two', vocalDelivery:'spoken'},
    {id:'last', start:2, duration:2, midi:69, velocity:.75, lyric:'ah'},
  ];
  return p;
}

describe('rhythmic speaking on a pitched staff', () => {
  it('prints unpitched x heads at a common staff position without contaminating the key or lyric', () => {
    const p = mixed();
    const {abc} = toAbc(p);
    expect(abc.match(/!style=x!B/g)).toHaveLength(2);
    expect(abcjs.parseOnly(abc)[0].warnings ?? []).toEqual([]);
    const xml = toMusicXml(p);
    expect(xml.match(/<unpitched>/g)).toHaveLength(2);
    expect(xml.match(/<notehead>x<\/notehead>/g)).toHaveLength(2);
    expect(xml.match(/<pitch>/g)).toHaveLength(2);
    const [part] = fromMusicXml(xml).parts;
    expect(part.role).not.toBe('percussion');
    expect(part.notes.map(n => [n.start, n.duration, n.lyric, n.vocalDelivery])).toEqual([
      [0,.5,'la',undefined],[.5,.5,'hey','spoken'],[1,1,'two','spoken'],[2,2,'ah',undefined],
    ]);
    expect(part.notes.filter(n => !n.vocalDelivery).map(n=>n.midi)).toEqual([73,69]);
  });

  it('never loads the model guesses as pitched samples, or plays them as melody in MIDI', () => {
    const p = mixed();
    expect(sampleRequests(p).map(([,pitch])=>pitch)).toEqual([73,69]);
    const data = parseMidi(toMidi(p));
    const events = data.tracks.flat().filter(e=>e.type==='noteOn');
    expect(events.filter(e=>e.channel!==9).map(e=>e.noteNumber)).toEqual([73,69]);
    expect(events.filter(e=>e.channel===9)).toHaveLength(2);
  });

  it('keeps vocal range and jumps separate from articulation rhythm', () => {
    const p = mixed();
    const report = inspectArrangement(p);
    expect(report.ranges[0]).toMatchObject({low:69,high:73,violations:0});
    expect(report.warnings.join('')).not.toContain('跳进');
    expect(report.breathing?.[0].longestPhraseSeconds).toBeCloseTo(2.4);
  });

  it('keeps the original pitch proposal when reverting a delivery change and clears the mark on a rest', () => {
    const p = mixed();
    const at = {partId:p.parts[0].id,noteId:'talk'};
    const sung = modifyNote(p, at, {vocalDelivery:undefined});
    expect(sung.parts[0].notes[1]).toMatchObject({midi:38, lyric:'hey',start:.5});
    const rest = modifyNote(p, at, {midi:null});
    expect(rest.parts[0].notes[1].vocalDelivery).toBeUndefined();
    expect(validateProject(rest)).toEqual([]);
    expect(p.parts[0].notes[1].vocalDelivery).toBe('spoken');
  });

  it('rejects ambiguous delivery flags on rests and kit notes', () => {
    const p=mixed();
    p.parts[0].notes[1].midi=null;
    expect(validateProject(p)).not.toEqual([]);
    p.parts[0].notes[1].midi=38;
    p.parts[0].role='percussion';
    expect(validateProject(p)).not.toEqual([]);
  });

  it('changes a full selection in one edit and keeps lyrics, positions and pitch proposals recoverable', () => {
    const p = mixed();
    const part = p.parts[0];
    const selection = part.notes.map(n => ({partId:part.id,noteId:n.id}));
    const spoken = setVocalDelivery(p, selection, 'spoken');
    expect(spoken.parts[0].notes.every(n=>n.vocalDelivery==='spoken')).toBe(true);
    expect(sampleRequests(spoken)).toEqual([]);
    expect(p.parts[0].notes[0].vocalDelivery).toBeUndefined();
    const reverted = setVocalDelivery(spoken, selection, undefined);
    const music = (notes: NoteEvent[]) => notes.map(n=>[n.id,n.start,n.duration,n.midi,n.lyric]);
    expect(music(reverted.parts[0].notes)).toEqual(music(part.notes));
    expect(reverted.parts[0].notes.every(n=>!n.vocalDelivery)).toBe(true);
    expect(validateProject(reverted)).toEqual([]);
    part.notes[3].arpeggio = true;
    expect(()=>setVocalDelivery(p,selection,'spoken')).toThrow(/琶音/);
    expect(p.parts[0].notes[0].vocalDelivery).toBeUndefined();
  });

  it('does not let a spoken pitch guess change the inferred harmony', () => {
    const p=mixed();
    const v=p.parts[0];
    const melodic = [v.notes[0],v.notes[3]];
    const baseline = {...p, parts:[{...v,notes:melodic}]};
    expect(inferChords(p)).toEqual(inferChords(baseline));
    expect(inferKey(p)).toEqual(inferKey(baseline));
  });
});

describe('the words are still part of the written Solo', () => {
  it('omits speech from the pitch-comparison overlay, including its stored estimate', () => {
    const p = mixed();
    expect(sourceWindowNotes(p, p.parts[0].id, 0, 10).map(r => r.note.id)).toEqual(['first','last']);
  });

  it('lets a singer enter over speech but still avoids a sung semitone on the downbeat', () => {
    const p = mixed();
    const lead = p.parts[0];
    lead.role = 'lead';
    const talk = {...lead.notes[1], start:0, midi:73};
    lead.notes = [talk];
    p.chords = [{ start:0, duration:4, symbol:'C', pitches:[60,64,67] }];
    for (const [id, midi] of [['s',72], ['a',64], ['t',55], ['b',48]] as const) {
      p.parts.push({...lead, role:id === 'b' ? 'bass' : 'harmony', id:'voice-' + id,
        notes:[{id, start:id === 's' ? .5 : 0, duration:2, midi, velocity:.6}]});
    }
    expect(ensembleSoprano(p).parts[1].notes[0].start).toBe(0);
    delete talk.vocalDelivery;
    expect(ensembleSoprano(p).parts[1].notes[0].start).toBe(.5);
  });

  it('counts spoken attacks and words without assigning a pitch range or treating a count as an instrumental intro', () => {
    const p = mixed();
    p.measures = 3;
    const lead = p.parts[0];
    const [first, talk, count, last] = lead.notes;
    lead.notes = [talk, count, {...first,start:8}, {...last,start:8.5,duration:1}];
    const brief = describeScore(p, lead.id);
    expect(brief.phrases[0]).toMatchObject({firstBar:1, startBeat:.5, endBeat:2, attacks:2, lyricAttacks:2,
      spokenAttacks:2, low:null, high:null, firstPitch:null, lastPitch:null});
    expect(brief.phrases[1]).toMatchObject({low:69, high:73});
    expect(phrasePlan(p,lead.id)?.sections[0].kind).toBe('verse');
    talk.midi = 112;
    count.midi = 4;
    expect(describeScore(p, lead.id)).toEqual(brief);
  });

  it('keeps rhythmic events within the sung phrase and ignores placeholder pitch in a layered vocal', () => {
    const p = mixed();
    const lead = p.parts[0];
    expect(describeScore(p, lead.id).phrases).toMatchObject([{attacks:4,spokenAttacks:2,low:69,high:73}]);
    lead.notes[0].duration = 2;
    expect(upperMelody(lead).map(n => n.id)).toEqual(['first','last']);
  });

  const options: ArrangementOptions = {preset:'solo-satb',style:'pop',difficulty:'medium',percussion:false,transpose:0};
  it.each(['v2','lyrical','source-chant','groove','jazz-ballad'] as const)('preserves the count but ignores its proposed pitch in %s', engine => {
    const source = createDemoProject();
    const lead = source.parts[0];
    const words = lead.notes.filter(n => n.midi !== null).slice(0,4);
    words.forEach((n,i)=>Object.assign(n, {lyric:String(i+1), midi:38, vocalDelivery:'spoken'}));
    const run = () => arrangeForVoices(source, {...options,engine,leadPartId:lead.id,
      accompanimentIds:['piano','cello'],bassPartId:'cello',
      ...(engine === 'groove' ? {groovePhrasing:'pulse', sopranoDevelopment:'whole-song',
        bassDevelopment:'phrase', sopranoEnsemble:'choir'} as const : {})});
    const a = run();
    words.forEach(n=>n.midi=95);
    const b = run();
    const keys = (n: NoteEvent) => [n.start,n.duration,n.lyric,n.vocalDelivery];
    for (const score of [a,b]) {
      const solo = score.parts.find(p=>p.role==='lead')!;
      expect(solo.notes.filter(n=>n.vocalDelivery).map(keys)).toEqual(words.map(keys));
      expect(solo.range?.[0]).toBeGreaterThan(38);
      expect(solo.range?.[1]).toBeLessThan(95);
    }
    const voices=(p:typeof a)=>p.parts.slice(1).map(v=>v.notes.map(n=>[n.start,n.duration,n.midi]));
    expect(voices(b)).toEqual(voices(a));
  });
});
