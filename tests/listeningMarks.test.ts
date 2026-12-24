import { it, expect } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import {
  listeningTimeline,
  listeningKey,
  sameListeningScore,
  listeningExport,
  mergeListening,
} from '../src/lib/listeningMarks';

function score() {
  const source = recording(120);
  const choir = { ...smallChoir, Solo: 2, S: 2, A: 2, VP: 1 } as const;
  const draft = recommendDraft(source, source.parts[0], choir);
  const { project } = generateArrangementVersion(source, draft);
  source.originalAudio = {
    name: 'private',
    url: 'blob:private',
    duration: 24,
    offsetSeconds: -1,
    tempo: 120,
  };
  return { source, project };
}

it('keeps the score, reference and audio clocks distinct across cuts, inserts and an unaligned coda', () => {
  const { source, project } = score();
  project.tempo = 90;
  project.arrangement!.measureMap = [2, null, 8, 9];
  source.originalAudio!.alignedThroughBar = 8;
  const { locate } = listeningTimeline(project, source, 2, 8);
  expect(locate(9.5)).toMatchObject({
    bar: 3,
    beatInBar: 2.5,
    from: 7.5,
    to: 11.5,
    referenceBar: 7,
    sourceBar: 8,
    sourceSeconds: 13.75,
  });
  expect(locate(9.5).scoreSeconds).toBeCloseTo((9.5 * 60) / 90);
  expect(locate(6)).toMatchObject({ sourceSeconds: null, sourceBar: null, referenceBar: null });
  expect(locate(12)).toMatchObject({ sourceBar: 9, sourceSeconds: null, referenceBar: null });
  source.timeSignature = project.timeSignature = [6, 8];
  const compound = listeningTimeline(project, source, 2);
  expect(compound.locate(0.5)).toMatchObject({ beatInBar: 2, from: 0, to: 1.5 });
  expect(compound.locate(compound.end).to).toBe(compound.end);
});

it('keeps an audition journal for mix changes but isolates edited scores', async () => {
  const { project } = score();
  const other = structuredClone(project);
  other.parts[0].volume = 0;
  other.parts[1].solo = true;
  expect(sameListeningScore(project, other)).toBe(true);
  expect(await listeningKey(other)).toBe(await listeningKey(project));
  other.parts[0].notes[0].duration += 1;
  expect(sameListeningScore(project, other)).toBe(false);
  expect(await listeningKey(other)).not.toBe(await listeningKey(project));
});

it('retains concurrent presses, a missing entrance, and the audible mix, without including media', () => {
  const { project, source } = score();
  const section = project.parts.filter((p) => /^S[12]$/.test(p.shortName));
  section.forEach((p) => {
    p.notes = [];
  });
  project.parts[0].solo = true;
  const { point } = listeningTimeline(project, source);
  const marks = (['O', 'S'] as const).map((id) => ({
    id,
    created: 5,
    updated: 5,
    point: point(id, 4.5, true, project.parts)!,
  }));
  expect(marks[1].point.partIds).toHaveLength(2);
  expect(marks[1].point.audible).toEqual([project.parts[0].id]);
  const out = listeningExport(project, 'digest', marks);
  expect(out.marks[1].context.map((c) => c.notes)).toEqual([[], []]);
  expect(JSON.stringify(out)).not.toContain('blob:private');
  const deletion = { ...marks[0], updated: 6, point: null };
  expect(mergeListening([deletion], marks)).toEqual([marks[1], deletion]);
});
