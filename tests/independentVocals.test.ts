import { describe, expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { arrangeDivisi } from '../src/lib/arrangeDivisi';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import {
  generateArrangementVersion,
  generateRecommendedVersion,
  musicalContent,
} from '../src/lib/arrangementVersions';
import {
  assignDuets,
  carriesReprise,
  currentVocalLayers,
  octaveLeads,
  overlapsVocalLayer,
  unclaimedPhrases,
} from '../src/lib/independentVocals';
import { fillSectionUnisons } from '../src/lib/sectionUnison';
import { validateProject } from '../src/lib/music';
import type { BackingPhrase, EnsembleProfile, NoteEvent, ScorePart, ScoreProject } from '../src/lib/types';

const roster: EnsembleProfile = { ...smallChoir, Solo: 2, S: 2, A: 2, VP: 1 };
const line = (p: ScoreProject) =>
  p.parts
    .filter((v) => v.role === 'lead')
    .flatMap((v) => v.notes)
    .sort((a, b) => a.start - b.start);
const tune = (p: ScoreProject) => line(p).filter((n) => n.vocalTask !== 'countervoice');
const extra = (p: ScoreProject) => line(p).filter((n) => n.vocalTask === 'countervoice');
const shape = (line: NoteEvent[]) => line.map((n) => [n.start, n.duration, n.midi, n.lyric, n.vocalDelivery]);
const end = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;
const clone = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;

it.each(['same', 'new lyric', 'missing guide', 'unpaired', 'shifted', 'edited', 'muted'])(
  'compares two independent statements before foregrounding a returning voice (%s)', (caseName) => {
    const p = recording(100);
    const [lead, backing] = p.parts;
    const phrase = (first: number, id: string) => [60, 62, 64, 62].map((midi, i) => ({
      id: id + i, midi, start: first + i / 2, duration: .5, velocity: .75, origin: 'transcribed' as const,
    }));
    const call = { ...phrase(16, 'answer')[0], duration: 2, midi: 72 };
    lead.notes = [...phrase(4, 'first'), call];
    const tune = phrase(16, 'tune');
    backing.notes = [...phrase(4, 'partner'), ...tune];
    p.source.analysis!.independentVocals!.phrases = [{
      branch: 'backing', kind: 'duet', anchors: [structuredClone(call)], backingAnchors: structuredClone(tune),
      notes: tune.map(n=>({...n, supportFrames: 6, pairedFrames: caseName==='unpaired' ? 1 : 4,
        sourceStartMs:n.start*600, sourceEndMs:end(n)*600})),
    }];
    if (caseName==='missing guide') backing.notes.shift();
    if (caseName==='new lyric') lead.notes[2].lyric = 'home';
    if (caseName==='shifted') p.tempo++;
    if (caseName==='edited') lead.notes[1].origin='manual';
    if (caseName==='muted') backing.muted=true;
    const [layer] = currentVocalLayers(p, lead);
    expect(carriesReprise(p,lead,layer)).toBe(caseName==='same');
  },
);

function write(p: ScoreProject, members = roster) {
  const options = recommendDraft(p, p.parts[0], members);
  return generateRecommendedVersion(p, options).project;
}

describe('Independent voices in a real first draft', () => {
  it.each(['clear', 'edited pitch', 'inserted rest', 'stale gate', 'single', 'parallel', 'impossible support'])(
    'seats simultaneous contrary motion only while both source lines still match (%s)', (issue) => {
      const source = recording(120);
      const [lead, guide] = source.parts;
      const data = source.source.analysis!;
      data.quality!.syllableVersion = 'vocal-syllables-1';
      const melody = [61, 63, 65, 67], reply = issue === 'parallel' ? [66, 68, 70, 72] : [69, 65, 62, 60];
      const entries = melody.map((midi, i): NoteEvent => ({
        id: 'sung'+i, start: 8 + i/2, duration: .5, velocity: .7, midi, origin: 'transcribed',
      }));
      lead.notes = [...lead.notes.filter(n => n.start < 8), ...entries, ...lead.notes.filter(n => n.start >= 12)];
      guide.notes = entries.map(n => ({...n, id: 'guide-'+n.id}));
      const [cue] = data.independentVocals!.phrases;
      data.independentVocals!.phrases = [cue];
      cue.branch = 'paired';
      cue.anchors = clone(entries);
      cue.backingAnchors = clone(guide.notes);
      cue.notes = guide.notes.map((n, i) => ({
        ...n, id: 'contrary-'+n.id, midi: reply[i], supportFrames: 5, pairedFrames: 4,
        sourceStartMs: n.start * 500, sourceEndMs: end(n) * 500,
      }));
      if (issue === 'edited pitch') entries[1].midi = 64;
      if (issue === 'inserted rest') guide.notes[2].duration = .25;
      if (issue === 'stale gate') cue.notes[0].duration = .25;
      if (issue === 'single') cue.notes[1].pairedFrames = 0;
      if (issue === 'impossible support') cue.notes[1].supportFrames = 20;
      const p = write(recording());
      p.parts = [clone(lead)];
      p.source = clone(source.source);
      assignDuets(source, p);
      expect(extra(p).map(n => n.midi)).toEqual(issue === 'clear' ? reply : []);
      expect(shape(tune(p))).toEqual(shape(lead.notes));
    },
  );

  it.each(['free', 'locked tail', 'written', 'linked', 'range', 'other chord'])
  ('keeps the recorded register when a whole generated pad can move: %s', (mode) => {
    const source = recording(108);
    const [lead, guide] = source.parts;
    const data = source.source.analysis!;
    data.quality!.syllableVersion = 'vocal-syllables-1';
    const [phrase] = data.independentVocals!.phrases;
    data.independentVocals!.phrases = [phrase];
    phrase.kind = 'harmony';
    phrase.notes[0].midi = guide.notes[0].midi = phrase.backingAnchors[0].midi = 70;
    lead.notes[1].midi = phrase.anchors[0].midi = 67;
    const base = write(source);
    const pad: NoteEvent = { id:'groove-a-1', midi:69, start:0, duration:4, origin:'arranged', velocity:.5 };
    if (mode === 'written') pad.sourceRef = 'fixed';
    if (mode === 'linked') pad.slurTo = 'tail';
    base.parts = [clone(lead), ...['s','a','t','b'].map((voice,i): ScorePart => ({
      ...clone(guide), id:'voice-'+voice, role:i === 3 ? 'bass' : 'harmony', range:[52,69],
      notes:[i === 1 ? pad : { ...pad, id:voice, midi:[76,69,55,48][i] }],
    }))];
    if (mode === 'range') base.arrangement!.options.ensemble!.ranges = { S:[60,69] };
    if (mode === 'other chord') base.chords[0].duration = 2;
    const snapshot = structuredClone([source,base]);
    const result = arrangeDivisi(base, ['S','A'], source, mode === 'locked tail' ? [{start:3,end:4}] : []);
    expect([source,base]).toEqual(snapshot);
    const alto = result.parts.find(v => v.id === 'voice-a')!.notes[0];
    const reply = result.parts.find(v => v.id === 'voice-s2')?.notes.find(n => n.sourceRef === guide.notes[0].id);
    if (mode === 'free') {
      expect(reply).toMatchObject({ midi:70, start:.5, duration:1.5, vocalTask:'recorded-harmony' });
      expect(alto).toMatchObject({ midi:64, start:0, duration:4 });
    } else {
      expect(reply).toBeUndefined();
      expect(alto).toEqual(pad);
    }
  });

  it('does not reserve a handoff for a rejected duet over a wide leap', () => {
    const source = recording();
    const [lead, guide] = source.parts;
    source.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    const [bad, good] = source.source.analysis!.independentVocals!.phrases;
    // A candidate rubs against the fixed tune. The second answer is usable.
    lead.notes[2].midi = 54;
    for (const layer of [bad, good]) {
      const n = layer.notes[0], backing = guide.notes.find(m => m.id === n.id)!;
      n.duration = backing.duration = 2;
      n.sourceEndMs = n.sourceStartMs + 1200;
      if (layer === bad) n.midi = backing.midi = 65;
      layer.anchors = lead.notes.filter(m => m.start < end(n) && end(m) > n.start).map(m => ({ ...m }));
      layer.backingAnchors = [{...backing}];
    }
    expect(currentVocalLayers(source, lead)).toHaveLength(2);
    const p = write(recording());
    p.parts = [clone(lead)];
    p.source = clone(source.source);
    assignDuets(source, p);
    expect(extra(p).map(n => n.sourceRef)).toEqual([good.notes[0].id]);
    expect(shape(tune(p))).toEqual(shape(lead.notes));
    const owner = (id: string) => p.parts.find(v => v.notes.some(n => n.id === id));
    expect(owner(lead.notes[1].id)).not.toBe(owner(lead.notes[2].id));
  });

  it.each(['held', 'singing', 'same attacks', 'single', 'unpaired', 'same source', 'outside range', 'rub'])(
    'checks the articulation of a measured reply over a sustained inner voice (%s)',
    (state) => {
      const source = recording();
      const [solo, guide] = source.parts;
      const data = source.source.analysis!.independentVocals!;
      const layer = data.phrases[0];
      data.phrases = [layer];
      if (state !== 'singing') solo.notes[1].vocalDelivery = 'spoken';
      layer.anchors = clone(solo.notes.slice(1, 3));
      const word = guide.notes[0];
      const attacks =
        state === 'single'
          ? [word]
          : [
              { ...word, duration: 0.5 },
              { ...word, id: 'answer', start: 1, duration: 1 },
            ];
      guide.notes = attacks;
      layer.backingAnchors = clone(attacks);
      layer.notes = attacks.map((n, i) => ({
        id: n.id,
        start: n.start,
        duration: n.duration,
        midi: n.midi!,
        sourceStartMs: state === 'same source' ? 300 : n.start * 600,
        sourceEndMs: end(n) * 600,
        supportFrames: 7,
        pairedFrames: i && state === 'unpaired' ? 0 : 5,
      }));
      const p = write(recording(), clone(roster));
      p.arrangement!.options.leadPartId = solo.id;
      if (state === 'outside range') p.arrangement!.options.ensemble!.ranges = { Solo: [52, 71] };
      const pad = {
        ...clone(guide),
        notes: state === 'same attacks' ? clone(attacks) : [{ ...word, id: 'pedal', start: 0, duration: 3 }],
      };
      if (state === 'rub') pad.notes.push({ ...word, midi: 71, id: 'clash' });
      p.parts = [clone(solo), pad];
      const fixed = clone([source, pad]);
      expect(currentVocalLayers(source, solo)).toEqual([layer]);
      assignDuets(source, p);
      expect(extra(p).map((n) => n.sourceRef)).toEqual(
        state === 'held' || state === 'singing' ? attacks.map((n) => n.id) : [],
      );
      expect(shape(tune(p))).toEqual(shape(solo.notes));
      expect([source, pad]).toEqual(fixed);
    },
  );

  function octave() {
    const source = recording();
    const [solo, guide] = source.parts;
    const data = source.source.analysis!.independentVocals!;
    const layer = data.phrases[0];
    data.phrases = [layer];
    solo.notes[0].lyric = undefined;
    solo.notes.splice(1, 2, { ...solo.notes[1], midi: 72, duration: 1.5 });
    Object.assign(guide.notes[0], { midi: 60, start: 0, duration: 3 });
    layer.anchors = [{ ...solo.notes[1] }];
    layer.backingAnchors = [{ ...guide.notes[0] }];
    layer.register = { main: 72, distinctFrames: 7 };
    Object.assign(layer.notes[0], { midi: 60, start: 0.75, duration: 1.25, sourceStartMs: 450 });
    const p = write(recording());
    p.parts = [structuredClone(solo)];
    p.arrangement!.options.leadPartId = solo.id;
    return { source, p, layer };
  }

  function crossing() {
    const source = recording();
    const [solo, guide] = source.parts;
    const data = source.source.analysis!.independentVocals!;
    const layer = data.phrases[0];
    data.phrases = [layer];
    guide.notes[0].midi = 60;
    layer.backingAnchors = [{ ...guide.notes[0] }];
    layer.branch = 'stereo';
    layer.register = { main: 72, guideId: guide.notes[0].id, contourFrames: 8, distinctFrames: 5 };
    layer.notes[0].id = 'stereo-' + guide.notes[0].id;
    return { source, solo, guide, layer };
  }

  function voicing() {
    const { source, solo, guide, layer } = crossing();
    const p = write(recording(), clone(roster));
    p.arrangement!.options.leadPartId = solo.id;
    p.arrangement!.options.engine = 'groove';
    const inner: ScorePart = {
      ...structuredClone(guide),
      id: 'voice-t',
      range: [53, 65],
      notes: [
        { id: 'a', start: 0, duration: 0.5, midi: 62, origin: 'arranged', velocity: 0.6 },
        { id: 'b', start: 0.5, duration: 1.5, midi: 59, origin: 'arranged', velocity: 0.5 },
        { id: 'c', start: 2, duration: 1, midi: 62, origin: 'arranged', velocity: 0.6 },
      ],
    };
    const bass: ScorePart = {
      ...structuredClone(guide),
      id: 'voice-b',
      role: 'bass',
      range: [40, 55],
      notes: [{ id: 'bass', start: 0, duration: 4, midi: 48, velocity: 0.6, origin: 'arranged' }],
    };
    p.parts = [structuredClone(solo), inner, bass];
    p.chords = [{ start: 0, duration: 4, symbol: 'Cmaj9', pitches: [48, 52, 55, 59, 62] }];
    return { source, p, inner, bass, layer };
  }

  it('lets a measured lead take precedence over a movable inner chord tone', () => {
    const { source, p, inner, bass } = voicing();
    const before = clone(inner.notes);
    const fixed = clone([source, p.chords, bass]);
    assignDuets(source, p);
    expect(
      line(p)
        .filter((n) => n.vocalTask === 'recorded-lead')
        .map((n) => n.midi),
    ).toEqual([72]);
    expect(inner.notes[1].midi).toBe(62);
    expect(inner.notes).toEqual(before.map((n) => (n.id === 'b' ? { ...n, midi: 62 } : n)));
    expect([source, p.chords, bass]).toEqual(fixed);
  });

  it.each(['held vowel', 'written text', 'response', 'range', 'lock'])(
    'tries a nearby chord member on a generated top harmony only when safe (%s)',
    (reason) => {
      const { source, p, inner } = voicing();
      inner.id = 'voice-s';
      inner.roleSource = 'manual'; // The seat is fixed in the generated ensemble, the note is not.
      inner.range = [60, 77];
      for (const note of inner.notes) note.midi! += 12;
      inner.notes[1].lyric = reason === 'written text' ? 'keep' : 'oo';
      if (reason === 'response') inner.notes[1].vocalTask = 'upper-answer';
      if (reason === 'range') p.arrangement!.options.ensemble!.ranges = { S: [70, 72] };
      const before = clone(p.parts);
      assignDuets(source, p, reason === 'lock' ? [{ start: 1.75, end: 2.5 }] : []);
      if (reason !== 'held vowel') {
        expect(p.parts).toEqual(before);
        return;
      }
      expect(
        line(p)
          .filter((n) => n.vocalTask === 'recorded-lead')
          .map((n) => n.midi),
      ).toEqual([72]);
      expect(inner.notes).toEqual(before[1].notes.map((n) => (n.id === 'b' ? { ...n, midi: 74 } : n)));
    },
  );

  it('protects an inner syllable even when the lock only covers its release', () => {
    const { source, p, inner } = voicing();
    inner.notes[1].duration = 3.5;
    inner.notes.pop();
    const before = clone(p.parts);
    assignDuets(source, p, [{ start: 3, end: 5 }]);
    expect(p.parts).toEqual(before);
    expect(p.arrangement!.report.warnings.some((w) => w.includes('主唱与已有声部冲突'))).toBe(true);
  });

  it.each([
    'manual',
    'source-chant',
    'ambiguous',
    'tied',
    'linked',
    'measured',
    'wrong-chord',
    'narrow',
    'singer',
    'bass',
    'articulation',
    'uncovered',
    'crossed',
    'occupied',
    'other-layer',
  ])('leaves all voices alone when there is no safe local voicing (%s)', (reason) => {
    const { source, p, inner, bass, layer } = voicing();
    const mid = inner.notes[1];
    if (reason === 'source-chant') p.arrangement!.options.engine = 'source-chant';
    if (reason === 'ambiguous') p.chords.push({ start: 1, duration: 3, symbol: 'F', pitches: [53, 57, 60] });
    if (reason === 'manual') mid.origin = 'manual';
    if (reason === 'tied') mid.tieTo = 'c';
    if (reason === 'linked') inner.notes[0].slurTo = mid.id;
    if (reason === 'measured') mid.sourceRef = 'recorded';
    if (reason === 'wrong-chord')
      p.chords = [
        { ...p.chords[0], duration: 1 },
        { start: 1, duration: 3, symbol: 'F#', pitches: [54, 58, 61] },
      ];
    if (reason === 'narrow') p.arrangement!.options.ensemble!.ranges = { T: [59, 59] };
    if (reason === 'singer') p.arrangement!.options.ensemble!.ranges = { Solo: [48, 69] };
    if (reason === 'bass') inner.role = 'bass';
    if (reason === 'articulation') mid.articulation = 'staccato';
    if (reason === 'uncovered') p.chords[0].duration = 1;
    if (reason === 'crossed') bass.notes[0].midi = 65;
    if (reason === 'occupied') p.parts[0].notes[1].lyric = 'kept';
    if (reason === 'other-layer') {
      layer.branch = 'backing';
      delete layer.register;
      const other = source.parts[1].notes[0];
      other.midi = 72;
      layer.backingAnchors = [{ ...other }];
      layer.notes[0].id = other.id;
    }
    const prior = clone(p.parts);
    assignDuets(source, p);
    expect(p.parts).toEqual(prior);
  });

  it('counts two sustained syllables over one answer and softens the answer only once', () => {
    const { source, solo, layer, guide } = crossing();
    // Two distinct held vowels over the same sustained response.
    const answer = solo.notes[2];
    answer.duration = 2.5;
    layer.anchors = [...solo.notes.slice(1, 3).map((n) => ({ ...n }))];
    const second = structuredClone(layer);
    const secondGuide = { ...guide.notes[0], id: 'second-entrance', start: 2, duration: 1.5 };
    guide.notes[0].duration = 1.5;
    guide.notes.splice(1, 0, secondGuide);
    layer.backingAnchors = [{ ...guide.notes[0] }];
    layer.notes[0].duration = 1.5;
    second.backingAnchors = [{ ...secondGuide }];
    second.anchors = [{ ...answer }];
    Object.assign(second.notes[0], {
      id: 'stereo-' + secondGuide.id,
      start: 2,
      duration: 1.5,
      sourceStartMs: 1200,
      sourceEndMs: 2100,
    });
    second.register!.guideId = secondGuide.id;
    source.source.analysis!.independentVocals!.phrases.push(second);
    expect(currentVocalLayers(source, solo)).toEqual([layer, second]);
    const result = write(source);
    const scored = line(result).filter((n) => n.vocalTask === 'recorded-lead');
    const reply = line(result).filter((n) => n.vocalTask === 'lead-response');
    expect(reply.find((n) => n.midi === answer.midi)!.velocity).toBeCloseTo(answer.velocity * 0.62);
    expect(scored).toHaveLength(2);
    expect(result.arrangement!.report.changes.find((m) => m.includes('句独立声线'))).toContain('2 句');
  });

  it('carries a recorded lead over an independent answer without replacing the answer', () => {
    const { source, solo, layer } = crossing();
    const before = structuredClone(source);
    expect(currentVocalLayers(source, solo)).toEqual([layer]);
    const first = write(source);
    expect(source).toEqual(before);
    const held = line(first).filter((n) => n.vocalTask === 'recorded-lead');
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ start: 0.5, duration: 1.5, midi: 72, sourceRef: layer.notes[0].id });
    const responses = line(first).filter((n) => n.vocalTask === 'lead-response');
    expect(shape(responses)).toEqual(shape(solo.notes.slice(1, 3)));
    expect(responses.every((n) => n.velocity < held[0].velocity)).toBe(true);
    expect(shape(line(first).filter((n) => n !== held[0]))).toEqual(shape(solo.notes));
    expect(validateProject(first)).toEqual([]);
    const locked = clone(first);
    locked.arrangement!.locks = [{ first: 1, last: 2 }];
    const again = generateArrangementVersion(source, locked.arrangement!.options, locked).project;
    expect(musicalContent(again)).toEqual(musicalContent(first));
    const one = write(source, { ...roster, Solo: 1 });
    expect(shape(line(one))).toEqual(shape(solo.notes));
    expect(one.parts.flatMap((p) => p.notes).some((n) => n.sourceRef === layer.notes[0].id)).toBe(false);
  });

  it.each(['edited', 'speech', 'unlinked', 'bad-clock', 'reused', 'unscored', 'forged', 'off-guide'])(
    'does not use a contested melody over a changed or unverified passage (%s)',
    (reason) => {
      const { source, solo, layer, guide } = crossing();
      if (reason === 'edited') solo.notes[1].origin = 'manual';
      if (reason === 'speech') solo.notes[1].vocalDelivery = 'spoken';
      if (reason === 'unlinked') layer.register!.guideId = 'missing';
      if (reason === 'bad-clock') layer.register!.contourFrames = 2;
      if (reason === 'reused') layer.notes[0].id = guide.notes[0].id;
      if (reason === 'unscored') delete layer.register;
      if (reason === 'forged') layer.register!.main = 60;
      if (reason === 'off-guide') guide.notes[0].duration -= 0.25;
      expect(currentVocalLayers(source, solo)).toEqual([]);
    },
  );

  it('distinguishes shared-stem evidence from a second isolated contour and rejects stale guides', () => {
    const { source, solo, layer, guide } = crossing();
    Object.assign(guide.notes[0], { duration: 2.5 });
    Object.assign(solo.notes[1], { midi: 60 });
    layer.anchors = solo.notes.slice(1, 3).map((n) => ({ ...n }));
    layer.backingAnchors = [{ ...guide.notes[0] }];
    layer.register = { main: 72, guideId: guide.notes[0].id, distinctFrames: 7, sharedFrames: 26 };
    Object.assign(layer.notes[0], { duration: 2.5, sourceEndMs: 1800, pairedFrames: 14, supportFrames: 29 });
    expect(currentVocalLayers(source, solo)).toEqual([layer]);
    const result = line(write(source));
    expect(result.filter((n) => n.vocalTask === 'recorded-lead').map((n) => n.midi)).toEqual([72]);
    expect(result.some((n) => n.vocalTask === 'lead-response' && n.midi === 60)).toBe(true);
    const observed = layer.register;
    for (const patch of [{ contourFrames: 8 }, { sharedFrames: 7 }, { sharedFrames: 33 }]) {
      layer.register = { ...observed, ...patch };
      expect(currentVocalLayers(source, solo)).toEqual([]);
    }
    layer.register = observed;
    for (const patch of [{ sourceStartMs: 700 }, { sourceEndMs: 1380 }, { supportFrames: 43 }]) {
      const original = layer.notes[0];
      layer.notes[0] = { ...original, ...patch };
      expect(currentVocalLayers(source, solo)).toEqual([]);
      layer.notes[0] = original;
    }
    solo.notes[1].midi = 62;
    expect(currentVocalLayers(source, solo)).toEqual([]);
  });

  it('keeps a pad in its register and lets the free singer pick up an octave leap', () => {
    const { source, p, layer } = octave();
    const prior = clone(source);
    expect(currentVocalLayers(source, source.parts[0])).toEqual([layer]);
    assignDuets(source, p);
    expect(source).toEqual(prior);
    expect(p.parts.filter((v) => v.role === 'lead')).toHaveLength(2);
    expect(shape(tune(p))).toEqual(shape(source.parts[0].notes));
    const pickup = p.parts.find((v) => v.notes.some((n) => n.start === 0))!;
    const held = pickup.notes.find((n) => n.vocalTask === 'countervoice');
    expect(held).toMatchObject({ midi: 60, start: 0.75, duration: 1.25, sourceRef: layer.notes[0].id });
    const top = p.parts.find((v) => v !== pickup)!.notes.find((n) => n.start === 0.5)!;
    expect(top.midi).toBe(72);
    expect(held!.velocity).toBeLessThan(top.velocity);
  });

  it.each([-3, 0, 2])('reserves the higher melody only over its measured octave pad, transpose %i', transpose => {
    const { source, p, layer } = octave();
    assignDuets(source, p);
    p.source.analysis!.quality!.syllableVersion = 'vocal-syllables-1';
    p.arrangement!.options.transpose = transpose;
    const top = tune(p).find(n => n.midi === 72)!;
    const pad = extra(p)[0];
    top.duration = 2;
    top.midi = 72 + transpose;
    pad.midi = 60 + transpose;
    expect(octaveLeads(p, [layer])).toEqual([top]);
    expect(octaveLeads(p, [])).toEqual([]);
    const wrong = clone(layer);
    wrong.anchors[0].id = 'other-phrase';
    expect(octaveLeads(p, [wrong])).toEqual([]);
    pad.duration = .25;
    expect(octaveLeads(p, [layer])).toEqual([]);
  });

  it.each([0.5, 1, 1.5])('keeps a split foreground on the same singer around a short pad at %s', (at) => {
    const { source, p, layer } = octave();
    const singer = source.parts[0];
    const copies = [0.5, 1, 1.5].map((start, i) => ({
      ...singer.notes[1],
      start,
      id: 'm' + i,
      duration: 0.5,
    }));
    singer.notes.splice(1, 1, ...copies);
    p.parts[0] = structuredClone(singer);
    layer.anchors = copies.filter((n) => n.start === at);
    Object.assign(layer.notes[0], {
      start: at,
      duration: 0.5,
      sourceStartMs: at * 600,
      sourceEndMs: (at + 0.5) * 600,
    });
    expect(currentVocalLayers(source, singer)).toEqual([layer]);
    assignDuets(source, p);
    expect(shape(tune(p))).toEqual(shape(singer.notes));
    const pickup = p.parts.find((v) => v.notes.some((n) => n.start === 0))!;
    const high = p.parts.find((v) => v !== pickup)!;
    expect(high.notes.filter((n) => n.start < 2).map((n) => n.start)).toEqual([0.5, 1, 1.5]);
    expect(
      pickup.notes.filter((n) => n.vocalTask === 'countervoice').map((n) => [n.start, n.duration]),
    ).toEqual([[at, 0.5]]);
  });

  it('never extrapolates a pad beyond its evidence or uses a stale register', () => {
    for (const invalid of ['wide', 'weak', 'swapped', 'missing', 'foreign', 'speech']) {
      const { source, layer } = octave();
      if (invalid === 'wide') layer.notes[0].duration = 3;
      if (invalid === 'weak') layer.register!.distinctFrames = 1;
      if (invalid === 'swapped') layer.register!.main = 48;
      if (invalid === 'missing') delete layer.register;
      if (invalid === 'foreign') layer.notes[0].id = 'unrelated';
      if (invalid === 'speech') source.parts[0].notes[1].vocalDelivery = 'spoken';
      expect(currentVocalLayers(source, source.parts[0])).toEqual([]);
    }
  });

  it('does not split a tied word when moving the pad', () => {
    const { source, p } = octave();
    p.parts[0].notes[0].slurTo = p.parts[0].notes[1].id;
    assignDuets(source, p);
    expect(p.parts.find((v) => v.notes.some((n) => n.start === 0))!.notes.some((n) => n.start === 0.5)).toBe(
      true,
    );
  });

  it('takes a measured pad through ordinary generation, saving and a locked repeat', () => {
    const { source } = octave();
    const p = write(source);
    expect(validateProject(p)).toEqual([]);
    expect(shape(tune(p))).toEqual(shape(source.parts[0].notes));
    expect(extra(p).map((n) => [n.midi, n.start, n.duration])).toEqual([[60, 0.75, 1.25]]);
    const previous = clone(p);
    previous.arrangement!.locks = [{ first: 1, last: 2 }];
    const replay = generateArrangementVersion(source, previous.arrangement!.options, previous);
    expect(musicalContent(replay.project)).toEqual(musicalContent(p));
    const single = write(source, { ...roster, Solo: 1 });
    expect(shape(tune(single))).toEqual(shape(tune(p)));
    expect(extra(single)).toEqual([]);
  });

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

  it.each([88, 112])('leaves room for a lower recorded attack before tying the middle vowel at %i', tempo => {
    const source = recording(tempo);
    const [lead, guide] = source.parts;
    const layers = source.source.analysis!.independentVocals!.phrases;
    for (const n of guide.notes) n.midi = 60;
    for (const l of layers) l.notes[0].midi = l.backingAnchors[0].midi = 60;
    const saved = clone(source);
    const score = write(source);
    expect(shape(tune(score))).toEqual(shape(lead.notes));
    expect(extra(score).map(n => [n.sourceRef, n.start, n.duration, n.midi])).toEqual(
      guide.notes.map(n => [n.id, n.start, n.duration, n.midi]));
    for (const note of extra(score)) {
      const here = score.parts.filter(v => v.role === 'harmony').flatMap(v => v.notes)
        .filter(n => n.start < end(note) && end(n) > note.start);
      expect(here.length).toBeGreaterThan(0);
      expect(here.every(n => Math.abs(n.midi! - note.midi!) > 1)).toBe(true);
    }
    expect(source).toEqual(saved);
    guide.notes[0].duration -= .25;
    expect(extra(write(source)).map(n => n.start)).toEqual([20.5]);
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
