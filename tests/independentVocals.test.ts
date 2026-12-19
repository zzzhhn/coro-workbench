import { describe, expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import {
  generateArrangementVersion,
  generateRecommendedVersion,
  musicalContent,
} from '../src/lib/arrangementVersions';
import { currentVocalLayers, overlapsVocalLayer, unclaimedPhrases } from '../src/lib/independentVocals';
import { fillSectionUnisons } from '../src/lib/sectionUnison';
import { validateProject } from '../src/lib/music';
import type { BackingPhrase, EnsembleProfile, NoteEvent, ScoreProject } from '../src/lib/types';

const roster: EnsembleProfile = { ...smallChoir, Solo: 2, S: 2, A: 2, VP: 1 };
const line = (p: ScoreProject) =>
  p.parts
    .filter((v) => v.role === 'lead')
    .flatMap((v) => v.notes)
    .sort((a, b) => a.start - b.start);
const tune = (p: ScoreProject) => line(p).filter((n) => n.vocalTask !== 'countervoice');
const extra = (p: ScoreProject) => line(p).filter((n) => n.vocalTask === 'countervoice');
const shape = (line: NoteEvent[]) => line.map((n) => [n.start, n.duration, n.midi, n.lyric, n.vocalDelivery]);
const end = (n: NoteEvent) => n.start + n.duration;
const clone = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;

function write(p: ScoreProject, members = roster) {
  const options = recommendDraft(p, p.parts[0], members);
  return generateRecommendedVersion(p, options).project;
}

describe('Independent voices in a real first draft', () => {
  it('keeps complete observed words on either side of one shared tone without joining across it', () => {
    const phrase: BackingPhrase = {
      kind: 'parallel',
      notes: [69, 67, 65, 60, 65, 67, 65].map((midi, i) => ({
        start: i / 2,
        midi,
        duration: 0.5,
        observed: true,
      })),
      anchors: Array.from({ length: 7 }, (_, i) => ({ id: 'v' + i, midi: 57, start: i / 2, duration: 0.5 })),
    };
    const layers = recording().source.analysis!.independentVocals!.phrases;
    const before = structuredClone(phrase);
    const cues = unclaimedPhrases([phrase], layers);
    expect(phrase).toEqual(before);
    expect(cues.map((p) => p.notes)).toEqual([phrase.notes.slice(0, 3), phrase.notes.slice(4)]);
    expect(cues.map((p) => p.anchors)).toEqual([phrase.anchors.slice(0, 3), phrase.anchors.slice(4)]);
    expect(unclaimedPhrases([phrase], [])).toEqual([phrase]);
    expect(unclaimedPhrases([{ ...phrase, kind: 'turn' }], layers)).toEqual([]);
    phrase.notes[1].observed = false;
    phrase.notes[5].midi = 65;
    expect(unclaimedPhrases([phrase], layers)).toEqual([]);
  });

  it('retains both musical lines once across relay, divisi, save and normal regeneration', () => {
    const source = recording();
    const before = structuredClone(source);
    const p = write(source);
    expect(source).toEqual(before);
    expect(p.arrangement!.options.vocalWriting).toBe('ensemble-2');
    expect(validateProject(p)).toEqual([]);
    expect(p.parts.filter((v) => v.role === 'lead')).toHaveLength(2);
    expect(shape(tune(p))).toEqual(shape(source.parts[0].notes));
    expect(extra(p).map((n) => [n.start, n.duration, n.midi])).toEqual([
      [0.5, 1.5, 72],
      [20.5, 1.5, 72],
    ]);
    for (const n of extra(p)) {
      expect(p.parts.flatMap((v) => v.notes).filter((m) => m.sourceRef === n.sourceRef)).toHaveLength(1);
    }
    for (const v of p.parts) {
      expect(v.notes.every((n, i) => !i || n.start >= end(v.notes[i - 1]) - 1e-5)).toBe(true);
    }
    const round = clone(p);
    const repeat = generateArrangementVersion(clone(source), round.arrangement!.options, round);
    expect(musicalContent(repeat.project)).toBe(musicalContent(p));
    expect(repeat.identical).toBe(true);
  });

  it.each([78, 114, 140])('pitches phrase answers and syncopations independently at %i bpm', (tempo) => {
    const s = recording(tempo);
    const p = write(s);
    const s2 = p.parts.find((v) => v.shortName === 'S2')!;
    const a2 = p.parts.find((v) => v.shortName === 'A2')!;
    const answers = s2.notes.filter((n) => n.vocalTask === 'upper-answer');
    const pulse = a2.notes.filter((n) => n.vocalTask === 'inner-pulse');
    expect(answers.length).toBeGreaterThanOrEqual(2);
    expect(new Set(answers.map((n) => n.midi)).size).toBeGreaterThan(1);
    expect(pulse.length).toBeGreaterThanOrEqual(2);
    const attacks = s.parts.slice(2).flatMap((v) => v.notes.map((n) => n.start));
    expect(pulse.every((n) => attacks.includes(n.start))).toBe(true);
    expect(pulse.some((n) => n.start % 1 !== 0)).toBe(true);
    for (const n of [...answers, ...pulse]) {
      expect(
        s.chords
          .find((c) => c.start <= n.start && c.start + c.duration >= end(n))!
          .pitches.some((m) => (m - n.midi!) % 12 === 0),
      ).toBe(true);
    }
    expect(p.parts.filter((v) => v.role === 'percussion')).toHaveLength(1);
    expect(
      p.parts.find((v) => v.role === 'percussion')!.notes.some((n) => n.start % 4 === 0.75 && n.midi === 46),
    ).toBe(true);
  });

  it('does not force a second solo or replace delayed copies with new pitches', () => {
    const source = recording();
    expect(extra(write(source, { ...roster, Solo: 1 }))).toEqual([]);
    expect(extra(write(source, { ...roster, ranges: { Solo: [48, 68] } }))).toEqual([]);
    const opts = recommendDraft(source, source.parts[0], roster);
    const historical = generateRecommendedVersion(source, { ...opts, vocalWriting: 'ensemble-1' }).project;
    expect(extra(historical)).toEqual([]);
    delete source.source.analysis!.independentVocals;
    const fallback = write(source);
    expect(extra(fallback)).toEqual([]);
    expect(shape(tune(fallback))).toEqual(shape(source.parts[0].notes));
  });

  it('retires only stale notes and abstains on damaged clocks, empty-gap edits or duplicate IDs', () => {
    const s = recording(),
      lead = s.parts[0],
      guide = s.parts[1];
    const data = s.source.analysis!.independentVocals!;
    expect(currentVocalLayers(s, lead)).toHaveLength(2);
    lead.notes[1].lyric = 'real';
    expect(currentVocalLayers(s, lead)).toHaveLength(2);
    lead.notes[1].vocalDelivery = 'spoken';
    expect(currentVocalLayers(s, lead)).toHaveLength(1);
    delete lead.notes[1].vocalDelivery;
    guide.notes[0].duration = 0.75;
    expect(currentVocalLayers(s, lead)).toHaveLength(1);
    guide.notes[0].duration = 1.5;
    data.phrases.push(clone(data.phrases[0]));
    expect(currentVocalLayers(s, lead)).toHaveLength(2);
    data.offsetSeconds = 0.25;
    expect(currentVocalLayers(s, lead)).toEqual([]);
    data.offsetSeconds = 0;
    data.phrases[1].notes[0].pairedFrames = 0;
    expect(currentVocalLayers(s, lead)).toHaveLength(1);
    data.phrases[0].notes[0].sourceStartMs = 90000;
    data.phrases.length = 2;
    expect(currentVocalLayers(s, lead)).toEqual([]);
  });

  it('keeps an accepted countervoice tail without cutting the other singer at the barline', () => {
    const source = recording();
    const p = write(source);
    const n = extra(p)[0];
    n.duration = 4;
    n.origin = 'manual';
    p.arrangement!.locks = [{ first: 1, last: 1 }];
    const result = generateArrangementVersion(source, p.arrangement!.options, p).project;
    expect(extra(result)[0]).toEqual(n);
    expect(tune(result).find((m) => m.start === 4)?.midi).toBe(60);
    expect(shape(tune(result))).toEqual(shape(source.parts[0].notes));
    expect(validateProject(result)).toEqual([]);
  });

  it('requires a live observation for each entrance and respects a hand-assigned line', () => {
    const source = recording();
    const [lead, guide] = source.parts;
    const claims = currentVocalLayers(source, lead);
    expect(overlapsVocalLayer([{ midi: 60, start: 0.5, duration: 0.3 }], claims)).toBe(true);
    expect(overlapsVocalLayer([{ midi: 60, start: 2, duration: 0.3 }], claims)).toBe(false);
    expect(overlapsVocalLayer([{ midi: 67, start: 0.5, duration: 0.3 }], claims)).toBe(false);
    guide.notes[0].origin = 'manual';
    expect(currentVocalLayers(source, lead)).toHaveLength(1);
    expect(extra(write(source)).map((n) => n.start)).toEqual([20.5]);
    guide.roleSource = 'manual';
    expect(currentVocalLayers(source, lead)).toEqual([]);
    expect(extra(write(source))).toEqual([]);
  });

  it('places synchronous backing material with a section and never as a second solo', () => {
    const source = recording();
    const layers = source.source.analysis!.independentVocals!.phrases;
    for (const l of layers) l.kind = 'harmony';
    const result = write(source);
    expect(extra(result)).toEqual([]);
    const cues = result.parts.flatMap((p) => p.notes.filter((n) => n.vocalTask === 'recorded-harmony'));
    expect(cues.map((n) => n.sourceRef).sort()).toEqual(layers.map((l) => l.notes[0].id).sort());
    expect(cues.map((n) => n.start).sort((a, b) => a - b)).toEqual([0.5, 20.5]);
  });

  it('does not manufacture a melodic answer from speech, or a syncopation from straight quarter notes', () => {
    const source = recording();
    const [lead, , bass, kit] = source.parts;
    for (const part of [bass, kit]) part.notes = part.notes.filter((n) => Number.isInteger(n.start));
    for (const note of lead.notes) if (note.start < 16) note.vocalDelivery = 'spoken';
    const a = write(source);
    expect(shape(tune(a))).toEqual(shape(lead.notes));
    expect(a.parts.flatMap((p) => p.notes).some((n) => n.vocalTask === 'inner-pulse')).toBe(false);
    const answers = a.parts.flatMap((p) => p.notes).filter((n) => n.vocalTask === 'upper-answer');
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.every((n) => n.start >= 16)).toBe(true);
  });

  it('uses source timing and available seats, not the name of a song or a target number of events', () => {
    const source = recording(108);
    const expected = write(source);
    source.title = 'Another title';
    source.source.filename = 'different.mp3';
    expect(musicalContent(write(source))).toEqual(musicalContent(expected));
    const fewer = write(source, { ...smallChoir, Solo: 2 });
    expect(fewer.parts.filter((v) => v.role === 'lead')).toHaveLength(2);
    expect(fewer.parts.filter((v) => v.role === 'percussion')).toEqual([]);
    expect(
      fewer.parts
        .flatMap((v) => v.notes)
        .some((n) => n.vocalTask === 'inner-pulse' || n.vocalTask === 'upper-answer'),
    ).toBe(false);
  });

  it('keeps the measured release intact in an early phrase, even with no relay cut', () => {
    const s = recording();
    const [lead, guide] = s.parts;
    lead.notes = lead.notes.slice(0, 3);
    guide.notes = guide.notes.slice(0, 1);
    const p = write(s);
    expect(extra(p)).toHaveLength(1);
    expect(shape(tune(p))).toEqual(shape(lead.notes));
    expect(new Set(p.parts.filter((v) => v.role === 'lead' && v.notes.length).map((v) => v.id)).size).toBe(2);
  });

  it('keeps a designated answer independent when section unison is applied again', () => {
    const s = recording();
    const v = s.parts[1];
    v.name = v.shortName = 'S2';
    const one = { ...v, id: 's1', name: 'S1', shortName: 'S1', notes: [] };
    v.notes[0].vocalTask = 'recorded-harmony';
    s.parts = [one, v];
    const filled = fillSectionUnisons(s).project.parts[0].notes;
    expect(filled.some((n) => n.start < 4)).toBe(false);
    expect(filled.some((n) => n.start > 20)).toBe(true);
  });
});
