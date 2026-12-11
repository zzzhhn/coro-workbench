import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { modifyNote, transposeProject } from '../src/lib/editor';
import { setPartStaffLayout } from '../src/lib/scoreTools';
import { markRejectedLeadRange } from '../src/lib/leadOwnership';
import { onsetPreviewEnvelope, selectOnsetPreview } from '../src/lib/onsetPreview';
import type { LeadOnsetGesture, NoteEvent } from '../src/lib/types';

const note = (id: string, start: number, midi: number): NoteEvent =>
  ({ id, start, midi, duration: 1, velocity: .8, origin: 'transcribed' });

function fixture() {
  const project = createBlankProject();
  project.tempo = 120;
  project.source.kind = 'audio';
  const gesture: LeadOnsetGesture = {
    noteId: 'onset', targetMidi: 64, startBeat: 4, durationBeats: 1, direction: 'up',
    points: [{ seconds: 0, cents: -105 }, { seconds: .055, cents: -60 }, { seconds: .12, cents: -5 }],
  };
  project.parts[0] = {
    ...project.parts[0], id: 'game-vocals', role: 'lead',
    notes: [note('before', 3, 63), note('onset', 4, 64), note('after', 5, 65)],
  };
  project.source.analysis = {
    transforms: [], leadOnsetPreview: { version: 'lead-onset-preview-1', partId: 'game-vocals', gestures: [gesture] },
  };
  return { project, gesture };
}

describe('measured onset preview', () => {
  it('retains the same measured curve through a lyric, level or staff edit but not a rewritten attack', () => {
    const { project, gesture } = fixture();
    const target = { partId: 'game-vocals', noteId: 'onset' };
    const word = modifyNote(project, target, { lyric: 'ah' });
    const level = modifyNote(word, target, { velocity: .58 });
    const staff = setPartStaffLayout(level, target.partId, 'treble').project;
    for (const edited of [word, level, staff]) {
      const event = selectOnsetPreview(edited)?.clips[0];
      expect(event?.note).toMatchObject({ id: 'onset', midi: 64, lyric: 'ah', origin: 'manual' });
      expect(event?.gesture).toEqual(gesture);
    }
    const shifted = modifyNote(staff, target, { start: 4.25 });
    expect(selectOnsetPreview(modifyNote(shifted, target, { start: 4 }))).toBeUndefined();
    expect(selectOnsetPreview(modifyNote(staff, target, { midi: 65 }))).toBeUndefined();
    expect(selectOnsetPreview(modifyNote(staff, target, { graceBefore: [{ midi: 63, slash: true }] }))).toBeUndefined();
    expect(selectOnsetPreview(markRejectedLeadRange(staff, 2, 2))).toBeUndefined();
    expect(project.parts[0].notes[1].origin).toBe('transcribed');
  });

  it('does not present the old recording as a measured attack on a new pitch', () => {
    const {project} = fixture();
    const moved = transposeProject(project, 2);
    expect(moved.parts[0].notes[1]).toMatchObject({id:'onset', midi:66, origin:'transcribed'});
    expect(selectOnsetPreview(moved)).toBeUndefined();
    expect(selectOnsetPreview(transposeProject(moved,-2))?.clips).toHaveLength(1);
  });

  it('leaves a written grace attack alone even when the score still has its recognition ID', () => {
    const {project} = fixture();
    project.parts[0].notes[1].graceBefore = [{midi:62,slash:true}];
    const saved = structuredClone(project);
    expect(selectOnsetPreview(project)).toBeUndefined();
    expect(project).toEqual(saved);
    delete project.parts[0].notes[1].graceBefore;
    expect(selectOnsetPreview(project)?.clips).toHaveLength(1);
  });

  it('requires a unique recording anchor for older curves that have no target pitch', () => {
    const {project,gesture} = fixture();
    delete gesture.targetMidi;
    expect(selectOnsetPreview(project)).toBeUndefined();
    const anchor = {noteId:'onset', midi:64, startMs:2000, endMs:2500};
    const notes = [anchor];
    project.source.analysis!.leadEventAnchors = {version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:'a'.repeat(64),notes};
    expect(selectOnsetPreview(project)?.clips).toHaveLength(1);
    expect(selectOnsetPreview(transposeProject(project,1))).toBeUndefined();
    notes.push({...anchor});
    expect(selectOnsetPreview(project)).toBeUndefined();
  });

  it('does not attribute an ornament to a singer in a cross-separator conflict',()=>{
    const {project}=fixture();project.originalAudio={url:'/api/audio/'+ 'b'.repeat(32)+'/original.wav',name:'audio',tempo:120,offsetSeconds:0,duration:16};
    project.source.analysis!.separatorConflictReview={version:'separator-conflict-1',status:'checked',durationSeconds:16,windows:3,
      covered:[[1,12]],intervals:[[2.1,2.3]]};
    expect(selectOnsetPreview(project)).toBeUndefined();
    project.source.analysis!.separatorConflictReview.intervals=[];expect(selectOnsetPreview(project)?.clips).toHaveLength(1);
  });
  it('keeps neighboring written notes and leaves the score intact', () => {
    const { project, gesture } = fixture();
    const saved = structuredClone(project);
    const preview = selectOnsetPreview(project)!;
    expect(preview.part.notes.map(n => n.id)).toEqual(['before', 'onset', 'after']);
    expect(preview.clips).toEqual([{ from: 2, to: 7, note: project.parts[0].notes[1], gesture }]);
    expect(project).toEqual(saved);
  });

  it('requires the current attack to match a real measurement', () => {
    const { project, gesture } = fixture();
    const target = project.parts[0].notes[1];
    target.origin = 'manual';
    expect(selectOnsetPreview(project)).toBeUndefined();
    target.origin = 'transcribed';
    target.start += .25;
    expect(selectOnsetPreview(project)).toBeUndefined();
    target.start = gesture.startBeat;
    target.ornament = 'trill';
    expect(selectOnsetPreview(project)).toBeUndefined();
    delete target.ornament;
    delete project.source.analysis!.leadOnsetPreview;
    expect(selectOnsetPreview(project)).toBeUndefined();
  });

  it('does not reuse contested or explicitly rejected material', () => {
    const { project } = fixture();
    expect(selectOnsetPreview(markRejectedLeadRange(project, 2, 2))).toBeUndefined();
    project.source.analysis!.leadIdentityDisputes = {
      version: 'lead-identity-disputes-1', partId: 'game-vocals',
      intervals: [{ startBeat: 3.9, endBeat: 4.1, startSeconds: 1.95, endSeconds: 2.05, reason: 'competing-line',
        noteIds: ['before'], leadBranchPitches: [66], evidence: [] }],
      coverage: { totalNotes: 3, sharedNotes: 1, testedNotes: 1, conflictNotes: 1, disputedNotes: 1 },
    };
    expect(selectOnsetPreview(project)).toBeUndefined();
    delete project.source.analysis!.leadIdentityDisputes;
    project.source.analysis!.uncertaintyIntervals = [
      { partId: 'vocals', startSeconds: 2.1, endSeconds: 2.2, reason: 'check owner' },
    ];
    expect(selectOnsetPreview(project)).toBeUndefined();
  });

  it('rejects malformed or out-of-note envelope times rather than substituting a curve', () => {
    const { project, gesture } = fixture();
    gesture.points[2].seconds = .6;
    expect(selectOnsetPreview(project)).toBeUndefined();
    gesture.points[2].seconds = .04;
    expect(selectOnsetPreview(project)).toBeUndefined();
  });

  it('maps the measured envelope to the performed duration and releases to written pitch', () => {
    const { gesture } = fixture();
    const points = onsetPreviewEnvelope(gesture, .5, .75);
    expect(points[1].seconds).toBeCloseTo(.0825);
    expect(points.map(p => p.cents)).toEqual([-105, -60, -5, 0]);
    expect(points.at(-1)?.seconds).toBeCloseTo(.195);
    expect(gesture.points).toHaveLength(3);
  });
});
