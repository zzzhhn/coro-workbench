import { movingLine } from './lyricalBass';
import { pianoGround } from './keyboardBass';
import { resolveVamp } from './keyboardCadence';
import { interludeTones, pianoVoicing } from './keyboardHarmony';
import { ends, pc, includesTone, type Colour } from './recordingColours';
import { singChords, type SectionChord } from './sectionChords';
import type { ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';

type Cell = NonNullable<Colour['piano']>['keys'][number];

/** A high key can be a partial or the tail of a previous voicing. Listen for
 * an attack and a resonant body, giving preference to stepwise movement. */
function treble(cell: Cell, next: Cell, prev?: number) {
  const rank = ([m, w]: Cell[number]) => w + (m - 60) * 3 - (prev ? 4 * Math.abs(m - prev) : 0);
  return cell
    .filter(
      ([m, w, on]) =>
        m >= 60 && m <= 84 && w >= 18 && on != null && (w >= 50 || next.some(([n, h]) => n === m && h >= 12)),
    )
    .sort((x, y) => rank(y) - rank(x))[0]?.[0];
}

export function keyboardChoir(
  source: ScoreProject,
  p: ScoreProject,
  protectedSpans: { start: number; end: number }[],
  pads: Set<string>,
) {
  const opts = p.arrangement!.options;
  if (
    opts.engine !== 'lyrical' ||
    opts.recordingFeel !== 'flowing' ||
    opts.vocalSplit ||
    opts.balladPhrasing !== 'source-phrases' ||
    opts.accompanimentIds?.length ||
    !opts.divisi?.length
  )
    return;
  const bars = movingLine(source);
  const low = p.parts.find((v) => v.role === 'bass');
  const lead = p.parts.filter((v) => v.role === 'lead').flatMap((v) => v.notes.filter(hasPitch));
  const first = Math.min(...lead.map((n) => n.start)),
    final = Math.max(...lead.map(ends));
  const high = p.parts.find((v) => v.role === 'harmony');
  if (!bars || !low || !high?.range) return;
  pianoGround(p, low, bars);
  const [lo, hi] = high.range;
  const slots: SectionChord[] = [];
  let last: number | undefined;
  for (const [t, bar] of bars) {
    if (!bar.piano || !bar.chords.length || protectedSpans.some((r) => r.start < t + 4 && r.end > t))
      continue;
    const cells = bar.piano.keys;
    const breakBar = t > first && t + 4 < final && !lead.some((n) => n.start < t + 4 && ends(n) > t);
    if (!breakBar) last = undefined;
    if (!low.notes.some((n) => hasPitch(n) && n.start < t + 4 && ends(n) > t)) continue;
    for (const i of [0, 4]) {
      const a = t + i / 2,
        b = a + 2;
      const c = bar.chords.find((c) => c.start <= a && ends(c) >= b);
      if (!c || c.pitches.length < 3) continue;
      const local = cells.slice(i, i + 4);
      if (!breakBar) {
        const sounding = (n: { start: number; duration: number }) =>
          Math.min(ends(n), b) - Math.max(n.start, a) >= 0.25;
        const bottom = low.notes
          .filter(hasPitch)
          .filter(sounding)
          .map((n) => n.midi - opts.transpose);
        if (!bottom.length || local.filter((row) => row.length >= 2).length < 2) continue;
        const tune = lead.filter(sounding).map((n) => n.midi - opts.transpose);
        const selection = pianoVoicing(c, local, bottom, tune);
        // One guide tone over a moving bass is a deliberate sparse
        // voicing. Do not restore the generic triad in that space.
        if (selection.length >= 2 || (selection.length === 1 && local.every((row) => row.length >= 2)))
          slots.push({
            start: a,
            end: b,
            tones: selection.map((m) => pc(m + opts.transpose)),
            dynamic: tune.length ? 0.49 : 0.54,
          });
        continue;
      }
      const bass = low.notes.find((n) => hasPitch(n) && n.start <= a + 0.25 && ends(n) > a);
      if (!bass || bass.midi == null) continue;
      const bottom = bass.midi - opts.transpose;
      const firstShape = bar.chords[0];
      // A run high above a pedal can move the estimated chord without a
      // change in the accompaniment. Require a new lower attack as well.
      const pedal =
        i &&
        firstShape.start <= t &&
        includesTone(firstShape.pitches, bottom) &&
        low.notes.some((n) => n.start <= t + 0.25 && ends(n) >= t + 1.5 && n.midi === bass.midi) &&
        !local.some((row) => row.some(([m, w, ms]) => ms != null && w >= 35 && m < 60));
      const shape = pedal ? firstShape : c;
      const tones = interludeTones(shape.pitches, bottom);
      if (
        tones.length < 2 ||
        (!pedal && local.filter((r) => r.some(([m]) => includesTone(shape.pitches, m))).length < 2)
      )
        continue;
      const key = treble(
        local[0].filter(([m]) => tones.includes(pc(m))),
        local[1],
        last,
      );
      let top = key == null ? undefined : key + opts.transpose;
      if (top != null) {
        if (top > hi) top -= 12;
        if (top < lo) top += 12;
        last = key;
      }
      // A step carried by a firmly attacked guide note can sing above a
      // held common tone. Do not give each passing key to a new singer.
      const reentry = lead.some((n) => n.start >= b && n.start < b + 0.5);
      slots.push({
        start: a,
        end: b,
        treble: top,
        tones: tones.map((m) => pc(m + opts.transpose)),
        dynamic: reentry ? 0.43 : 0.54,
        release: reentry ? b - 0.5 : undefined,
      });
    }
  }
  if (singChords(p, slots, pads)) {
    p.arrangement!.report.changes.push('内声部按钢琴实际按键保留延音，主唱休息时上声部接过钢琴乐句。');
    const played = [...bars.values()].filter((b) =>
      b.piano?.keys.some((row) => row.some(([, w, on]) => w >= 32 && on != null)),
    );
    if (played.length && !opts.formPlan && p.arrangement!.plan?.planner !== 'manual') {
      const until = source.parts.reduce(
        (end, v) => v.notes.reduce((r, n) => (n.midi != null ? Math.max(r, ends(n)) : r), end),
        0,
      );
      resolveVamp(p, Math.max(until, ...played.map((b) => b.start + 4), ...protectedSpans.map((s) => s.end)));
    }
  }
}
