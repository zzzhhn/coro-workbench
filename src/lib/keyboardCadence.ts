import { ends, pc, near } from './recordingColours';
import { MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import type { ScoreProject } from './types';

/** A written ending, never a change to the recording analysis. A recurring
 * I–iv vamp has faded on the borrowed chord with an unused bar after it.
 * Hold the common tone already being sung and let the bass resolve below.
 * An actual later entrance, another harmonic rhythm or a protected note
 * rules out this ending. */
export function resolveVamp(p: ScoreProject, recordedUntil: number) {
  const [a, b, c, d] = p.chords.slice(-4);
  if (
    !d ||
    !p.key ||
    p.key.endsWith('m') ||
    a.symbol !== p.key ||
    c.symbol !== p.key ||
    ![a, b, c, d].every((x) => x.pitches.length >= 3) ||
    [a, b, c].some((x, i) => x.duration !== 4 || ends(x) !== [b, c, d][i].start) ||
    d.duration <= 4 ||
    d.duration > 8 ||
    d.start % 4 ||
    recordedUntil > d.start + 4 ||
    d.start + 8 > p.measures * 4
  )
    return;
  const tonic = c.pitches[0];
  if (
    ![a, c].every((q) => pc(q.pitches[0] - tonic) === 0 && pc(q.pitches[1] - tonic) === 4) ||
    ![b, d].every(
      (q) =>
        pc(q.pitches[0] - tonic) === 5 &&
        pc(q.pitches[1] - tonic) === 8 &&
        q.pitches.some((m) => pc(m - tonic) === 0),
    )
  )
    return;
  const t = d.start + 4;
  const voices = p.parts.filter((v) => v.role === 'harmony');
  const line = p.parts.find((v) => v.role === 'bass');
  if (
    !line?.range ||
    p.parts.some((v) => v.role === 'bass' && v !== line) ||
    !voices.length ||
    p.parts.some(
      (v) =>
        v.symbols?.length ||
        v.notes.some(
          (n) =>
            ends(n) > t &&
            (n.start < t - 8 ||
              n.midi == null ||
              n.origin !== 'arranged' ||
              n.sourceRef ||
              n.vocalTask ||
              n.writtenPitch ||
              n.graceBefore?.length ||
              n.ornament ||
              (n.lyric && !/^(oo|mm|hm+|dm)$/i.test(n.lyric)) ||
              n.tieTo ||
              n.slurTo ||
              n.sourceTuplet ||
              n.retainedLeadEvent ||
              v.role === 'lead' ||
              v.role === 'percussion'),
        ),
    )
  )
    return;
  const floor = line.notes.at(-1);
  const common = voices.flatMap((v) =>
    v.notes.filter((n) => n.start < t && ends(n) > t && n.midi != null && pc(n.midi - tonic) === 0),
  );
  if (
    !floor?.midi ||
    pc(floor.midi - tonic) !== 5 ||
    floor.start > t - 1 ||
    ends(floor) <= t ||
    !common.length
  )
    return;
  const [lo, hi] = line.range;
  const target = near(tonic, (lo + hi) / 2);
  if (
    target < lo ||
    target > hi ||
    Math.abs(target - floor.midi) > 7 ||
    common.some((n) => n.midi! < target + 12)
  )
    return;
  const breath = Math.ceil(((MIN_BREATH_SECONDS * p.tempo) / 60) * 4) / 4;
  const limit = (phraseLimitSeconds(p.arrangement!.options.difficulty) * p.tempo) / 60;
  const room = Math.min(
    ...voices
      .filter((v) => v.notes.some((n) => common.includes(n)))
      .map(
        (v) => (vocalPhrases(v.notes, p.tempo).find((x) => x.start < t && x.end > t)?.start ?? 0) + limit - t,
      ),
  );
  const length = Math.min(3.5, Math.floor(room * 2) / 2);
  if (
    length < 2 ||
    floor.start > t - breath - 0.5 ||
    voices.some((v) => v.notes.some((n) => n.start < t && ends(n) > t && n.start > t - breath - 0.5))
  )
    return;
  for (const v of voices) {
    v.notes = v.notes.filter((n) => n.start < t);
    for (const n of v.notes)
      if (ends(n) > t) n.duration = t - n.start + (common.includes(n) ? length : -breath);
  }
  floor.duration = t - floor.start - breath;
  line.notes.push({
    id: 'vamp-tonic-' + t,
    midi: target,
    start: t,
    duration: length,
    lyric: 'Mm',
    origin: 'arranged',
    velocity: 0.46,
  });
  d.duration = 4;
  p.chords.push({ ...c, pitches: [...c.pitches], start: t });
  p.arrangement!.report.changes.push(
    '尾奏反复的主和弦与小下属和弦渐弱，合唱补写收束：上方保持共同音，低音回到主音。',
  );
}
