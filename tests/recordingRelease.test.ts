import { expect, it } from 'vitest';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { settleHeldOutro } from '../src/lib/recordingRelease';
import { validateProject } from '../src/lib/music';
import { recording } from './fixtures/vocalRecording';

function sustained() {
  const s = recording(95);
  const d = generateRecommendedVersion(s, recommendDraft(s, s.parts[0])).project;
  s.measures = d.measures = 16;
  s.chords.at(-1)!.duration = 20;
  d.chords = structuredClone(s.chords);
  const m = d.arrangement!;
  m.plan!.sections = [
    { ...m.plan!.sections[0], startBar: 1, bars: 12 },
    { id: 'tail', kind: 'outro', label: 'End', startBar: 13, bars: 4, energy: 1, texture: 'pad', bass: 'sustain' },
  ];
  m.measureMap = Array.from({ length: 16 }, (_, i) => i + 1);
  const singers = d.parts.filter((v) => v.role === 'harmony').slice(0, 3);
  singers.forEach((v, i) => {
    const midi = [67, 64, 60][i];
    const sustain = {
      id: v.id + '-first',
      start: 48,
      duration: 6 + i,
      velocity: 0.7,
      midi,
      lyric: 'Oo',
      origin: 'arranged' as const,
    };
    v.notes.push(sustain, { ...sustain, id: v.id + '-again', start: 54.5 + i, duration: 9.5 - i });
  });
  return { s, d, singers };
}

it('ends on the first common breath after a static release, preserving the recording and source map', () => {
  const { s, d, singers } = sustained();
  const old = structuredClone({ s, d });
  const next = settleHeldOutro(s, d);
  expect(next.measures).toBe(14);
  expect(next.arrangement!.measureMap).toEqual(d.arrangement!.measureMap!.slice(0, 14));
  expect(next.arrangement!.plan!.sections.at(-1)).toMatchObject({ startBar: 13, bars: 2 });
  for (const v of singers) {
    const voice = next.parts.find((t) => t.id === v.id)!;
    expect(voice.notes.slice(0, -1)).toEqual(v.notes.slice(0, -2));
    expect(voice.notes.at(-1)).toEqual({ ...v.notes.at(-2), duration: 6 });
    expect(voice.symbols).toEqual([{ tool: 'diminuendo', staff: 1, beat: 48, endBeat: 54 }]);
  }
  expect(next.parts[0]).toEqual(d.parts[0]);
  expect(validateProject(next)).toEqual([]);
  expect({ s, d }).toEqual(old);
});

it.each([
  'lock',
  'held source',
  'new attack',
  'new harmony',
  'manual',
  'source lyrics',
  'pitched change',
  'measured response',
  'tie',
  'long pause',
  'symbols',
  'single breath',
  'short finish',
  'reordered time',
  'custom plan',
  'no solo',
  'new words',
  'entered rest',
])('protects %s in or across the ending', (reason) => {
  const { s, d, singers } = sustained();
  const voice = singers[0];
  const n = voice.notes.at(-1)!;
  if (reason === 'lock') d.arrangement!.locks = [{ first: 14, last: 16 }];
  if (reason === 'held source') s.parts[0].notes.at(-1)!.duration = 6;
  if (reason === 'new attack') s.parts.at(-1)!.notes.push({ ...n, start: 50, duration: 0.25 });
  if (reason === 'new harmony') s.chords.push({ ...s.chords.at(-1)!, start: 60, duration: 4 });
  if (reason === 'manual') n.origin = 'manual';
  if (reason === 'source lyrics') n.lyric = 'hey';
  if (reason === 'pitched change') n.midi = 72;
  if (reason === 'measured response') n.vocalTask = 'upper-answer';
  if (reason === 'tie') voice.notes.at(-2)!.tieTo = n.id;
  if (reason === 'long pause') {
    n.start += 2;
    n.duration -= 2;
  }
  if (reason === 'symbols') voice.symbols = [{ tool: 'tempo-rit', beat: 48, staff: 1, endBeat: 55 }];
  if (reason === 'single breath') singers.slice(1).forEach((v) => v.notes.pop());
  if (reason === 'short finish') d.chords.at(-1)!.duration = 10;
  if (reason === 'reordered time') d.arrangement!.measureMap![13] = 7;
  if (reason === 'custom plan') d.arrangement!.plan!.planner = 'manual';
  if (reason === 'no solo') d.parts[0].id = 'different';
  if (reason === 'new words') d.parts[0].notes.push({ ...n, vocalDelivery: 'spoken' });
  if (reason === 'entered rest') d.parts[0].notes.push({ ...n, midi: null, origin: 'manual' });
  expect(settleHeldOutro(s, d)).toBe(d);
});
it('protects carried locks on the source clock after earlier cuts', () => {
  const { s, d } = sustained();
  s.measures += 4;
  d.arrangement!.measureMap = d.arrangement!.measureMap!.map((x) => x! + 4);
  expect(settleHeldOutro(s, d, [{ start: 65, end: 67 }])).toBe(d);
});
