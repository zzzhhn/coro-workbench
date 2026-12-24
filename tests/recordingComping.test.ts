import { describe, expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion, musicalContent } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { writeRecordingParts } from '../src/lib/recordingParts';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const profile = { ...smallChoir, S: 2, A: 2, Solo: 2, VP: 1 } as const;
const arrange = (p: ScoreProject, transpose = 0) => generateArrangementVersion(p, {
  ...recommendDraft(p, p.parts[0], profile), transpose,
}).project;
const inside = (a: number) => (n: NoteEvent) => n.start >= a && n.start < a+4;
const accents = (p: ScoreProject, a: number) => p.parts.flatMap(v => v.notes.filter(inside(a)))
  .filter(n => n.id.startsWith('chop-'));

function strings(tempo = 115) {
  const p = recording(tempo), analysis = p.source.analysis!, bass = p.parts[2];
  analysis.quality!.syllableVersion = 'vocal-syllables-1';
  // One full bar with a clear harmonic attack but no held harmony label.
  p.chords = p.chords.filter(c => c.start !== 24);
  analysis.comping = {version:'detached-chords-1', partId:bass.id, bpm:tempo, offsetSeconds:0,
    bars:[12, 24, 32].map(start => {
      const accents = bass.notes.filter(inside(start)).map(n => {
        n.duration = .5;
        const t = Math.round(n.start*60000/tempo);
        return { ...n, sourceStartMs:t, sourceEndMs:t+160, pitches: [64,67,72,57] };
      });
      return { start, accents, chords:structuredClone(p.chords.filter(c => c.start === start)) };
    }),
  };
  return p;
}

describe('detached chords from a recording', () => {
  it.each([[87, 2], [115, -3], [148, 0]])('writes the actual rests at %s bpm, transposed by %s', (bpm, shift) => {
    const source = strings(bpm), before = structuredClone(source), p = arrange(source, shift);
    expect(source).toEqual(before);
    expect(validateProject(p)).toEqual([]);
    for (const start of [12,24,32]) {
      const notes = accents(p, start);
      expect([...new Set(notes.map(n => n.start))]).toEqual([start, start+1.5]);
      for (const n of notes) {
        expect(n).toMatchObject({origin:'arranged', duration:.5});
        expect(n.sourceRef).toBeUndefined();
        expect([0,4,7,9]).toContain((n.midi!-shift)%12);
      }
    }
    expect(accents(p,16)).toHaveLength(0);
    const replay = generateArrangementVersion(source,p.arrangement!.options,p).project;
    expect(musicalContent(replay)).toEqual(musicalContent(p));
  });

  it.each(['move','mute','tie','manual','lyric','rest','chord','time','short','bins'])('invalidates the whole affected bar on %s', change => {
    const source = strings(), bass = source.parts[2];
    const note = bass.notes.find(inside(12))!;
    const a = source.source.analysis!.comping!.bars[0].accents[0];
    if (change === 'move') note.start += .25;
    if (change === 'mute') note.velocity = 0;
    if (change === 'manual') note.origin = 'manual';
    if (change === 'lyric') note.lyric = 'keep';
    if (change === 'tie') bass.notes[bass.notes.indexOf(note)-1].tieTo = note.id;
    if (change === 'rest') bass.notes.splice(bass.notes.indexOf(note)+1,0,{...note,id:'extra',start:13});
    if (change === 'chord') source.chords.find(c => c.start === 12)!.pitches[2]++;
    if (change === 'time') { a.sourceStartMs += 400; a.sourceEndMs += 400; }
    if (change === 'short') a.sourceEndMs = a.sourceStartMs + 20;
    if (change === 'bins') a.pitches = [60,72];
    const p = arrange(source);
    expect(accents(p,12)).toHaveLength(0);
    expect(accents(p,24).length).toBeGreaterThan(0);
  });

  it('keeps recorded and linked events, reserved bars and the edge of a sustained note', () => {
    const source = strings(), p = arrange(source);
    p.parts.forEach(v => { v.notes = []; });
    const top = p.parts.find(v => v.id === 'voice-s')!;
    const second = p.parts.find(v => v.id === 'voice-s2')!;
    const n: NoteEvent = {id:'groove-s-1', origin:'arranged', midi:72, start:12, duration:.5, velocity:.6};
    top.notes = [{...n, slurTo:'groove-s-2'}, {...n, id:'groove-s-2', start:13.5}];
    second.notes = [{...n, id:'measured', midi:69, sourceRef:'v', vocalTask:'recorded-harmony'}];
    const saved = structuredClone([top.notes,second.notes]);
    const hold = {...n, id:'held', start:31, duration:3, sourceRef:'held-note'};
    second.notes.push({...hold});
    writeRecordingParts(source,p,[{start:24,end:26}]);
    expect([top.notes.filter(inside(12)),second.notes.filter(inside(12))]).toEqual(saved);
    expect(second.notes).toContainEqual(hold);
    expect(accents(p,24)).toHaveLength(0);
    expect(accents(p,32).length).toBeGreaterThan(0);
  });
});
