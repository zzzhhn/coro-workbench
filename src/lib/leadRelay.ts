import { beatsPerBar } from './music';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScoreProject } from './types';
import { MIN_BREATH_SECONDS, phraseLimitSeconds } from './vocalBreathing';
import { hasPitch, vocalPitchRange } from './vocalDelivery';

const end = (n: NoteEvent) => n.start + n.duration;

// Assign a single written melody. This does not attempt to identify the
// voices on a recording. An isolated syllable is not a good hand-off.
export function relayLead(project: ScoreProject, duets: Array<{ start: number; end: number }> = []) {
  const meta = project.arrangement!;
  const solo = project.parts.find((p) => p.role === 'lead');
  if (!solo || project.parts.some((p) => p !== solo && p.role === 'lead')) return;
  const notes = [...solo.notes].sort((a, b) => a.start - b.start);
  const { seconds } = scoreClock(project);
  const bar = beatsPerBar(project);
  const sections = new Set(meta.plan?.sections.map((s) => s.startBar - 1));
  const index = new Map(notes.map((n, i) => [n.id, i]));
  const cuts: { i: number; strength: number }[] = [];
  const time = [0];
  let protectedThrough = -1;
  let prior: NoteEvent | undefined;
  for (const [i, n] of notes.entries()) {
    const audible = n.midi !== null && n.velocity > 0;
    time.push(time[i] + (audible ? seconds(end(n)) - seconds(n.start) : 0));
    if (
      audible &&
      prior &&
      i > protectedThrough &&
      !duets.some((d) => d.start < n.start && d.end > n.start) &&
      !prior.lyric?.trim().endsWith('-') &&
      !(n.sourceTuplet && n.sourceTuplet.index > 0)
    ) {
      const pause = seconds(n.start) - seconds(end(prior));
      const delivery = hasPitch(prior) !== hasPitch(n);
      const section =
        sections.has(Math.floor(n.start / bar)) && Math.floor(prior.start / bar) < Math.floor(n.start / bar);
      const cadence = /[.!?,，。！？]$/.test(prior.lyric?.trim() ?? '');
      if (pause >= MIN_BREATH_SECONDS || (pause >= 0.12 && (delivery || cadence || section))) {
        cuts.push({
          i,
          strength: Math.min(1.5, pause) + Number(delivery) + Number(cadence) * 0.4 + Number(section),
        });
      }
    }
    if (audible) prior = n;
    for (const target of [n.tieTo, n.slurTo])
      if (target) protectedThrough = Math.max(protectedThrough, index.get(target) ?? -1);
  }
  // Minimise interruptions over complete turns, allowing long instrumental
  // rests without treating them as singing time.
  const budget = phraseLimitSeconds(meta.options.difficulty);
  const row = [{ i: 0, strength: 0, cost: 0, from: -1 }];
  for (const cut of [...cuts, { i: notes.length, strength: 0 }]) {
    let cost = Infinity,
      from = 0;
    for (let j = row.length - 1; j >= 0; j--) {
      const d = (time[cut.i] - time[row[j].i]) / budget;
      const price =
        row[j].cost +
        0.65 +
        2 * Math.max(0, d - 0.7) ** 2 +
        12 * Math.max(0, 0.42 - d) ** 2 -
        Math.min(1.4, row[j].strength * 0.6);
      if (price < cost) {
        cost = price;
        from = j;
      }
      if (d > 2) break;
    }
    row.push({ ...cut, cost, from });
  }
  const turns: number[] = [];
  for (let j = row.length - 1; j > 0; j = row[j].from) turns.unshift(row[j].i);
  if (turns.length < 2 && !duets.length) {
    meta.report.warnings.push('没有合适的乐句交接处，主旋律由一人演唱。');
    return;
  }
  const lines: [NoteEvent[], NoteEvent[]] = [[], []];
  turns.forEach((to, i) => lines[i % 2].push(...notes.slice(turns[i - 1] ?? 0, to)));
  const parts = lines.map((line, i) => ({
    ...solo,
    id: i ? 'solo-b' : solo.id,
    name: i ? 'Solo B' : 'Solo A',
    shortName: i ? 'Solo B' : 'Solo A',
    color: i ? '#8c618b' : solo.color,
    notes: line,
    range: vocalPitchRange(line),
    ...(i ? { symbols: undefined } : {}),
  }));
  project.parts.splice(project.parts.indexOf(solo), 1, ...parts);
  if (turns.length > 1)
    meta.report.changes.push(`两位领唱按乐句接唱，共交接 ${turns.length - 1} 次。保留原主旋律、念白和连线。`);
}
