import { beatsPerBar } from './music';
import { ends, pc } from './recordingColours';
import { phraseLimitSeconds, planVocalBreaths } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import { isBaritone } from './sectionUnison';
import type { NoteEvent, ScoreProject } from './types';

// Work between the actual sung bass and the lowest sounding upper part.
// A sustained root can hold the beat against an anticipated fifth in Bass.
// Else favour nearby thirds/sevenths and leave space for a low tenor reply.
export function addBaritone(p: ScoreProject) {
  const { options, report } = p.arrangement!;
  if (!options.ensemble?.Bar || p.parts.some(isBaritone)) return;
  const low = p.parts.find((v) => v.role === 'bass');
  if (!low) return;
  const bar = beatsPerBar(p);
  const strum = options.recordingFeel === 'strummed' && options.engine === 'groove';
  const range: [number, number] = options.ensemble.ranges?.Bar ?? [43, 60];
  const bass = low.notes.filter(hasPitch);
  const inner = p.parts.filter((v) => v.role === 'harmony').flatMap((v) => v.notes.filter(hasPitch));
  const lead = p.parts.filter((v) => v.role === 'lead').flatMap((v) => v.notes.filter(hasPitch));
  const line: NoteEvent[] = [];
  for (const chord of p.chords) {
    if (!chord.pitches.length) continue;
    const root = chord.pitches[0];
    const chordEnd = Math.min(ends(chord), p.measures * bar);
    let shortPulse = false;
    for (let start = chord.start; start < chordEnd - 1e-6;) {
      const nextBar = (Math.floor(start / bar) + 1) * bar;
      const pulse =
        strum &&
        bass.some((n) => n.id.startsWith('pluck-b-') && n.start >= nextBar - bar && n.start < nextBar);
      const singing = lead.some((n) => n.start < nextBar && ends(n) > nextBar - bar);
      const step = pulse ? (singing && !shortPulse ? bar / 2 : bar / 4) : bar;
      const end = Math.min(chordEnd, (Math.floor(start / step) + 1) * step);
      const overlaps = (n: NoteEvent) => n.start < end - 1e-6 && ends(n) > start + 1e-6;
      const lows = bass.filter(overlaps);
      const above = inner.filter(overlaps);
      const melody = lead.filter(overlaps);
      const floor = Math.max(range[0], ...lows.map((n) => n.midi + 3));
      const ceiling = Math.min(range[1], ...above.map((n) => n.midi - 2));
      const prev = line.at(-1);
      let chosen: number | undefined,
        best = Infinity;
      if (lows.length && (above.length || pulse) && end - start >= 0.5) {
        for (let midi = floor; midi <= ceiling; midi++) {
          if (
            !chord.pitches.some((m) => pc(m - midi) === 0) ||
            melody.some((n) => Math.abs(n.midi - midi) <= 1)
          )
            continue;
          const motion = prev && start - ends(prev) < bar / 2 ? Math.abs(prev.midi! - midi) : 0;
          if (motion > 7) continue;
          const interval = pc(midi - root);
          const colour = [3, 4, 10, 11].includes(interval);
          const cost =
            0.4 * Math.abs(midi - 52) +
            0.55 * motion +
            (pulse && !interval ? -5 : colour ? -2 : 0) +
            (above.some((n) => pc(n.midi - midi) === 0) ? 3 : 0) +
            (lows.some((n) => n.midi === midi - 3 && midi < 50) ? 3 : 0);
          if (cost < best) {
            best = cost;
            chosen = midi;
          }
        }
      }
      // A tenor pickup may close the gap halfway through a two-beat pulse.
      // Try one beat in that case; don't retune the answering singer.
      if (chosen === undefined && pulse && !shortPulse && end - start >= bar / 2) {
        shortPulse = true;
        continue;
      }
      shortPulse = false;
      if (chosen !== undefined) {
        line.push({
          id: 'baritone-' + start,
          origin: 'arranged',
          midi: chosen,
          start,
          duration: end - start,
          velocity: start % bar ? 0.46 : 0.55,
          lyric: pulse ? 'Dum' : 'Oo',
        });
      }
      start = end;
    }
  }
  if (!line.length) {
    report.warnings.push('男高和低音之间没有合适的音域，请调整男中音音域。');
    return;
  }
  let serial = 0;
  const { notes } = planVocalBreaths(
    line,
    p.tempo,
    bar,
    phraseLimitSeconds(options.difficulty),
    () => 'baritone-air-' + ++serial,
    0.25,
    { preferReattack: true },
  );
  p.parts.splice(p.parts.indexOf(low), 0, {
    id: 'voice-bar',
    name: 'Baritone · 男中',
    shortName: 'Bar.',
    role: 'harmony',
    roleSource: 'manual',
    instrument: low.instrument,
    program: low.program,
    clef: 'bass',
    color: '#8a6658',
    pan: 0.06,
    range,
    notes,
    volume: 0.54,
    muted: false,
    solo: false,
  });
  report.changes.push(
    strum
      ? '男中音在正拍托住和声，给低音的提前音和男高的弱拍留出位置。'
      : '男中音在男高与低音之间补唱和弦音。',
  );
}
