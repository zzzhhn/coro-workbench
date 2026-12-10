import abcjs from 'abcjs';
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { fromMusicXml, toAbc, toMidi, toMusicXml, validateProject } from '../src/lib/music';
import { parseProject, serializeProject } from '../src/lib/storage';
import { performanceNotes } from '../src/lib/performance';
import { modifyNote, transposeProject } from '../src/lib/editor';
import { arrangeForVoices } from '../src/lib/arrange';
import { prepareEngravingTune } from '../src/lib/engraving';
import { sampleRequests } from '../src/lib/audio';

const doc = (measures: string) =>
  `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
const attr =
  '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const note = (pitch: string, rest: string, duration: number, voice = '1', extra = '') =>
  `<note>${pitch ? `<pitch><step>${pitch}</step><octave>4</octave></pitch>` : '<rest/>'}<duration>${duration}</duration><voice>${voice}</voice><type>${rest}</type>${extra}</note>`;
const grace = (pitch: string, type = '16th', mark = 'slash="yes"', voice = '1', alter = '') =>
  `<note><grace ${mark}/><pitch><step>${pitch}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>4</octave></pitch><voice>${voice}</voice><type>${type}</type></note>`;
const main = note('E', 'quarter', 4, '1', '<lyric><text>la</text></lyric>');
const xml = doc(
  `<measure number="1">${attr}${grace('D', '16th', 'slash="no" steal-time-following="25"', '1', '-1')}${main}${grace('F')}${grace('D', 'eighth')}${note('E', 'half', 8)}${note('', 'quarter', 4)}<backup><duration>16</duration></backup>${note('G', 'whole', 16, '2')}</measure>`,
);
const core = (n: { start: number; duration: number; midi: number | null }) => [n.start, n.duration, n.midi];

describe('written grace groups', () => {
  it('loads real samples for grace-only pitches at the time of the attack, not just for notes elsewhere in the score', () => {
    const p = fromMusicXml(xml);
    expect(
      sampleRequests(p, { from: 0, to: 0.2 })
        .map(([, midi]) => midi)
        .sort(),
    ).toEqual([61, 67]);
    expect(
      sampleRequests(p, { from: 0.26, to: 0.3 })
        .map(([, midi]) => midi)
        .sort(),
    ).toEqual([64, 67]);
    expect(sampleRequests(p).map(([, midi]) => midi)).toEqual(expect.arrayContaining([61, 64, 65, 62, 67]));
  });
  it('preserves marked pitches, slash, note value and timing on the correct host through project, MusicXML and notation', () => {
    const p = fromMusicXml(xml);
    const melody = p.parts[0].notes.filter((n) => n.voice === '1');
    expect(melody.map(core)).toEqual([
      [0, 1, 64],
      [1, 2, 64],
      [3, 1, null],
    ]);
    expect(melody[0].graceBefore).toMatchObject([
      { midi: 61, slash: false, type: '16th', stealFollowing: 25 },
    ]);
    expect(melody[1].graceBefore?.map((n) => n.midi)).toEqual([65, 62]);
    expect(p.parts[0].notes.find((n) => n.voice === '2')?.graceBefore).toBeUndefined();
    const reopened = fromMusicXml(toMusicXml(p));
    expect(reopened.parts[0].notes.filter((n) => n.graceBefore).map((n) => n.graceBefore)).toEqual(
      melody.slice(0, 2).map((n) => n.graceBefore),
    );
    expect(toMusicXml(p).match(/<grace\b/g) || []).toHaveLength(3);
    const abc = toAbc(p).abc;
    expect(abc.match(/\{/g) || []).toHaveLength(2);
    const tune = abcjs.parseOnly(abc)[0];
    expect(tune.warnings ?? []).toEqual([]);
    expect(serializeProject(parseProject(serializeProject(p)))).toBe(serializeProject(p));
  });
  it('plays only the grace host early segment, leaving its release, the chord clock and other singers intact', () => {
    const p = fromMusicXml(xml),
      original = structuredClone(p);
    const all = performanceNotes(p.parts[0], p.tempo),
      part = all.filter((n) => n.voice === '1' && n.midi !== null);
    expect(part.map((n) => n.midi)).toEqual([61, 64, 65, 62, 64]);
    expect(part[0].start).toBe(0);
    expect(part[0].duration).toBeCloseTo(0.25);
    expect(part[1].start).toBeCloseTo(0.25);
    expect(part[1].start + part[1].duration).toBe(1);
    expect(part.at(-1)!.start + part.at(-1)!.duration).toBeCloseTo(3);
    expect(all.filter((n) => n.voice === '2').map(core)).toEqual([[0, 4, 67]]);
    expect(p).toEqual(original);
    const midi = new Midi(toMidi(p)),
      ppq = midi.header.ppq;
    const notes = midi.tracks[0].notes;
    expect(notes.find((n) => n.midi === 61)?.ticks).toBe(0);
    expect(notes.find((n) => n.midi === 64)?.ticks).toBe(Math.round(0.25 * ppq));
  });
  it('does not steal from another lane, attach a dangling group, or promote a rest to a sung main note', () => {
    const p = fromMusicXml(
      doc(
        `<measure number="1">${attr}${note('D', 'whole', 16)}${grace('A', 'eighth', 'slash="yes"', '1')}<backup><duration>16</duration></backup>${note('C', 'whole', 16, '2')}</measure><measure number="2">${note('', 'quarter', 4)}${note('C', 'quarter', 4)}${grace('B', 'eighth', 'slash="yes"', '2')}</measure>`,
      ),
    );
    const attached = p.parts[0].notes.filter((n) => n.graceBefore);
    expect(attached).toHaveLength(1);
    expect(attached[0]).toMatchObject({ midi: null, voice: '1', start: 4 });
    expect(
      performanceNotes(p.parts[0], p.tempo)
        .filter((n) => n.start >= 4 && n.midi !== null)
        .map((n) => n.midi),
    ).toEqual([69, 60]);
    expect(p.source.warnings.join(' ')).toMatch(/倚音/);
  });
  it('transposes the grace with the host, clears it on an explicit rest edit, and refuses malformed data', () => {
    const p = fromMusicXml(xml),
      part = p.parts[0],
      first = part.notes.find((n) => n.graceBefore)!;
    const raised = transposeProject(p, 2);
    expect(
      performanceNotes(raised.parts[0], raised.tempo)
        .filter((n) => n.voice === '1' && n.midi !== null)
        .map((n) => n.midi),
    ).toEqual([63, 66, 67, 64, 66]);
    const rest = modifyNote(p, { partId: part.id, noteId: first.id }, { midi: null });
    expect(rest.parts[0].notes.find((n) => n.id === first.id)?.graceBefore).toBeUndefined();
    const corrupt = structuredClone(p);
    corrupt.parts[0].notes.find((n) => n.graceBefore)!.graceBefore![0].midi = 190;
    expect(validateProject(corrupt).join(' ')).toMatch(/倚音/);
  });
  it('preserves the short notes of an imported Solo when making a transposed choir draft', () => {
    const p = fromMusicXml(
      doc(`<measure>${attr}${grace('D')}${note('E', 'half', 8)}${note('G', 'half', 8)}</measure>`),
    );
    p.parts[0].role = 'lead';
    const draft = arrangeForVoices(p, {
      leadPartId: p.parts[0].id,
      preset: 'solo-satb',
      difficulty: 'medium',
      style: 'pop',
      percussion: false,
      transpose: 2,
    });
    const lead = draft.parts.find((part) => part.role === 'lead')!,
      first = lead.notes.find((n) => n.midi !== null)!;
    expect(first.graceBefore?.length).toBe(1);
    expect(performanceNotes(lead, draft.tempo).find((n) => n.midi !== null)?.midi).toBe(first.midi! - 2);
  });
  it('preserves written links and grace values in the engraving tree and across a chord-first export', () => {
    const marked = grace('F', '16th', 'slash="yes"').replace(
      '</note>',
      '<notations><slur type="start" number="1"/></notations></note>',
    );
    const p = fromMusicXml(
      doc(
        `<measure>${attr}${marked}${note('C', 'whole', 16, '1', '<notations><slur type="stop" number="1"/></notations>')}${note('A', 'whole', 16).replace('<note>', '<note><chord/>')}</measure>`,
      ),
    );
    const result = toAbc(p),
      t = prepareEngravingTune(abcjs.parseOnly(result.abc)[0], result);
    const events = t.lines
      .flatMap((l) => l.staff ?? [])
      .flatMap((s) => s.voices ?? [])
      .flat() as Array<{ el_type: string; gracenotes?: Array<{ duration: number }> }>;
    const ev = events.find((e) => e.el_type === 'note' && !!e.gracenotes?.length)!;
    expect(ev.gracenotes?.[0]).toMatchObject({
      duration: 2 / 16,
      acciaccatura: true,
      startSlur: [{ label: expect.any(Number) }],
    });
    const after = fromMusicXml(toMusicXml(p));
    expect(after.parts[0].notes.find((n) => n.graceBefore)?.midi).toBe(60);
    const played = performanceNotes(after.parts[0], p.tempo);
    expect(played.find((n) => n.midi === 69)?.start).toBe(0);
    expect(played.find((n) => n.midi === 60)!.start).toBeGreaterThan(0);
  });
  it('preserves unsupported scheduling instructions without silently treating them as following-time grace', () => {
    for (const [mark, field, expected] of [
      ['steal-time-previous="12.5"', 'stealPrevious', 12.5],
      ['make-time="1"', 'makeTimeBeats', 0.25],
    ] as const) {
      const p = fromMusicXml(doc(`<measure>${attr}${grace('D', 'eighth', mark)}${main}</measure>`));
      expect(p.parts[0].notes[0].graceBefore![0][field]).toBe(expected);
      expect(p.source.warnings.join('')).toContain(field==='makeTimeBeats'?'另加时长':'前一音');
      expect(performanceNotes(p.parts[0], p.tempo).map((n) => n.midi)).toEqual([64]);
      const reopened = fromMusicXml(toMusicXml(p));
      expect(reopened.parts[0].notes[0].graceBefore![0][field]).toBe(expected);
    }
  });
  it('does not cut a simultaneously sustained pitch on the MIDI channel to play a grace head', () => {
    const p = fromMusicXml(
      doc(
        `<measure>${attr}${grace('G')}${main}<backup><duration>4</duration></backup>${note('G', 'whole', 16, '2')}</measure>`,
      ),
    );
    expect(performanceNotes(p.parts[0], p.tempo).filter((n) => n.midi === 67)).toHaveLength(2);
    const midi = new Midi(toMidi(p)),
      gs = midi.tracks[0].notes.filter((n) => n.midi === 67);
    expect(gs).toHaveLength(1);
    expect(gs[0].durationTicks).toBe(4 * midi.header.ppq);
  });
  it('joins complementary split-bar fragments without filling a fictitious rest before the graced syllable', () => {
    const source = doc(
      `<measure number="1">${attr}${note('E', 'quarter', 4)}</measure><measure number="X1" implicit="yes">${grace('D')}${note('F', 'half', 8)}${note('G', 'quarter', 4)}</measure><measure number="3">${note('C', 'whole', 16)}</measure>`,
    );
    const p = fromMusicXml(source);
    expect(p.parts[0].notes.map(core)).toEqual([
      [0, 1, 64],
      [1, 2, 65],
      [3, 1, 67],
      [4, 4, 60],
    ]);
    expect(p.parts[0].notes[1].graceBefore?.length).toBe(1);
    // A genuinely incomplete regular bar not followed by its complementary implicit fragment stays a full bar.
    const noTail = fromMusicXml(source.replace('number="X1" implicit="yes"', 'number="2"'));
    expect(noTail.parts[0].notes[1].start).toBe(4);
    // A repeated section may begin with an independent pickup, not a continuation of the preceding bar.
    const separate = fromMusicXml(
      source.replace(
        'number="X1" implicit="yes">',
        'number="X1" implicit="yes"><barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>',
      ),
    );
    expect(separate.parts[0].notes[1].start).toBe(4);
  });
});
