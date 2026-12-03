import { XMLParser } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { fromMusicXml, toMusicXml, validateProject } from '../src/lib/music';
import { readNativeStaffSymbol, NATIVE_SYMBOL_DATA } from '../src/lib/musicXmlSymbols';
import { SYMBOL_TOOLS } from '../src/lib/symbolTools';
import type { NoteEvent, StaffSymbol } from '../src/lib/types';

const note = (id: string, start: number, midi = 60): NoteEvent => ({ id, start, midi, duration: 1, velocity: .75 });
const fingerprint = (notes: NoteEvent[]) => notes.filter(n => n.midi !== null).map(n => [n.midi, n.start, n.duration]);

describe('staff-symbol MusicXML interchange', () => {
  it('round-trips every catalog tool with exact staff, beat, endpoint, text and fingering', () => {
    const project = createBlankProject();
    project.measures = 30;
    project.parts[0].notes = Array.from({ length: 110 }, (_, beat) => note(`n${beat}`, beat, 60 + beat % 8));
    const marks: StaffSymbol[] = SYMBOL_TOOLS.map((tool, index) => ({ tool: tool.id, staff: 1, beat: index,
      ...(tool.icon.kind === 'line' && !['pedal-start', 'pedal-end', 'pedal-change'].includes(tool.id) ? { endBeat: index + 1 } : {}),
      ...(tool.group === 'text' || tool.group === 'fretboards' ? { text: tool.group === 'text' ? '慢慢地 <&> "轻"' : tool.notation || 'C' } : {}),
      ...(tool.group === 'fretboards' ? { frets: [-1, 3, 2, 0, 1, 0] } : {}),
    }));
    project.parts[0].symbols = marks;
    const original = structuredClone(project);
    const xml = toMusicXml(project);
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
    expect(parsed['score-partwise'].part.measure).toHaveLength(30);
    for (const tag of ['dynamics', 'wedge', 'octave-shift', 'pedal', 'words', 'dashes', 'bracket', 'frame', 'glissando', 'slide'])
      expect(xml).toContain(`<${tag}`);
    expect(xml).toContain('<clef id="coro-symbol-');
    expect(xml).toContain('<key id="coro-symbol-');
    expect(xml).toContain('慢慢地 &lt;&amp;&gt; &quot;轻&quot;');
    const restored = fromMusicXml(xml);
    expect(restored.parts[0].symbols).toEqual(marks);
    expect(fingerprint(restored.parts[0].notes)).toEqual(fingerprint(project.parts[0].notes));
    expect(restored.parts[0].notes.every(n => n.dynamic === undefined)).toBe(true);
    expect(restored.parts[0].pedals).toBeUndefined();
    expect(restored.source.warnings.join('')).not.toMatch(/谱号变化|调号变化|暂未导入/);
    expect(validateProject(restored)).toEqual([]);
    expect(project).toEqual(original);
  });

  it('keeps native signatures separate from the original first-measure attributes', () => {
    const project = createBlankProject();
    project.measures = 3;
    project.key = 'D';
    project.parts[0].clef = 'bass';
    project.parts[0].notes = [note('a', 0, 48), note('b', 5, 55)];
    project.parts[0].symbols = [
      { tool: 'clef-alto', beat: 5, staff: 1 }, { tool: 'key-e-flat', beat: 6, staff: 1 },
    ];
    const xml = toMusicXml(project);
    expect(xml).toContain('<forward><duration>960</duration></forward><attributes><clef id=');
    const restored = fromMusicXml(xml);
    expect(restored.timeSignature).toEqual([4, 4]);
    expect(restored.key).toBe('D');
    expect(restored.parts[0].clef).toBe('bass');
    expect(restored.parts[0].symbols).toEqual(project.parts[0].symbols);
    expect(fingerprint(restored.parts[0].notes)).toEqual(fingerprint(project.parts[0].notes));
  });

  it.each(['common', 'cut', 'hidden'] as const)('preserves the %s meter display', display => {
    const project = createBlankProject();
    project.meterDisplay = display;
    if (display === 'cut') project.timeSignature = [2, 2];
    const restored = fromMusicXml(toMusicXml(project));
    expect(restored.meterDisplay).toBe(display);
    expect(restored.timeSignature).toEqual(project.timeSignature);
  });

  it('exports octave lines with performed pitches and restores the original written pitches', () => {
    const project = createBlankProject();
    project.measures = 2;
    project.parts[0].notes = [note('a', 0), note('b', 1), note('c', 4)];
    project.parts[0].symbols = [{ tool: 'octave-8va', beat: 0, endBeat: 4, staff: 1 }];
    const xml = toMusicXml(project);
    expect(xml).toContain('<octave-shift type="down" size="8"');
    const tree = new XMLParser({ ignoreAttributes: false }).parse(xml)['score-partwise'];
    const pitched = tree.part.measure[0].note.filter((n: { pitch?: unknown }) => n.pitch);
    expect(pitched.map((n: { pitch: { octave: number } }) => n.pitch.octave)).toEqual([5, 5]);
    expect(fingerprint(fromMusicXml(xml).parts[0].notes)).toEqual(fingerprint(project.parts[0].notes));
  });

  it('does not duplicate a native fretboard harmony on export or import', () => {
    const project = createBlankProject();
    project.chords = [{ symbol: 'Am', start: 0, duration: 4, pitches: [57, 60, 64] }];
    project.parts[0].symbols = [{ tool: 'fretboard-am', beat: 0, staff: 1, text: 'Am', frets: [-1, 0, 2, 2, 1, 0] }];
    const xml = toMusicXml(project);
    expect(xml.match(/<kind text="m">/g)).toHaveLength(1);
    const restored = fromMusicXml(xml);
    expect(restored.chords.map(c => [c.symbol, c.start])).toEqual([['Am', 0]]);
    expect(restored.parts[0].symbols).toEqual(project.parts[0].symbols);
  });

  it('retains conventional external dynamics and pedal offsets without native duplicates', () => {
    const xml = `<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>4</divisions></attributes>
      <direction><direction-type><dynamics><f/></dynamics></direction-type><staff>1</staff></direction>
      <direction><direction-type><pedal type="start"/></direction-type><offset>2</offset><staff>1</staff></direction>
      <direction><direction-type><pedal type="stop"/></direction-type><offset>12</offset><staff>1</staff></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>`;
    const project = fromMusicXml(xml);
    expect(project.parts[0].notes[0].dynamic).toBe('f');
    expect(project.parts[0].pedals).toEqual([{ start: .5, end: 3 }]);
    expect(project.parts[0].symbols).toBeUndefined();
    const restored = fromMusicXml(toMusicXml(project));
    expect(restored.parts[0].pedals).toEqual(project.parts[0].pedals);
    expect(restored.parts[0].notes[0].dynamic).toBe('f');
  });

  it('rejects malformed native mark payloads without accepting arbitrary tools', () => {
    for (const data of ['{', JSON.stringify({ tool: 'unknown', staff: 1, beat: 0 }), JSON.stringify({ tool: 'text', staff: 1, beat: 0, text: 3 })])
      expect(readNativeStaffSymbol(NATIVE_SYMBOL_DATA + data)).toBeUndefined();
  });
});
