import { inspectArrangement } from './arrange';
import { hasPitch } from './vocalDelivery';
import { isBaritone } from './sectionUnison';
import { listeningWindow, sounding } from './arrangementAdvisor';
import { beatsPerBar, newId, validateProject } from './music';
import type { ArrangementFeedback, ChoirVoice, NoteEvent, ScorePart, ScoreProject } from './types';

export const feedbackLabels = {
  busy: '伴唱太满',
  empty: '伴唱太空',
  fragmented: '节奏太碎',
  repeated: '听起来太重复',
  harmony: '和弦不太舒服',
  difficult: '这个声部太难唱',
};
const eps = 1e-6;
const end = (n: NoteEvent) => n.start + n.duration;
const overlaps = (n: NoteEvent, from: number, to: number) => n.start < to - eps && end(n) > from + eps;
const pc = (n: number) => ((n % 12) + 12) % 12;
const parts = (p: ScoreProject) => p.parts.filter((v) => v.role === 'harmony' || v.role === 'bass');
const different = (x: number, y: number) => pc(x - y) !== 0;
const clash = (x: number, y: number) => [1, 11].includes(pc(x - y));
const stable = (p: ScorePart) => new Set(p.notes.flatMap((n) => [n.tieTo, n.slurTo].filter(Boolean)));

function allowed(project: ScoreProject, part: ScorePart, start: number, stop: number) {
  const [lo, hi] = part.range ?? [40, 77];
  const chords = project.chords.filter(
    (c) => c.pitches.length && c.start < stop - eps && c.start + c.duration > start + eps,
  );
  if (!chords.length) return [];
  const choir = parts(project);
  const place = choir.indexOf(part);
  const active = project.parts
    .filter((p) => p !== part && p.role !== 'percussion')
    .flatMap((p) =>
      p.notes
        .filter((n) => hasPitch(n) && sounding(n) && overlaps(n, start, stop))
        .map((n) => ({ at: choir.indexOf(p), pitch: n.midi! })),
    );
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter(
    (m) =>
      chords.every((c) => c.pitches.some((x) => !different(m, x))) &&
      active.every(({ at, pitch }) => !clash(m, pitch) && (at < 0 || (at < place ? pitch >= m : pitch <= m))),
  );
}

/** Keep original lead, inversions and accepted spans. A singer's custom range is
 * a constraint, never an instruction to transpose their written solo. */
export function fitRanges(project: ScoreProject) {
  const meta = project.arrangement!;
  if (!meta.options.ensemble?.ranges) return;
  const bar = beatsPerBar(project);
  for (const part of project.parts) {
    const key =
      part.role === 'lead' ? 'Solo' : isBaritone(part) ? 'Bar' :
        (part.id.match(/^voice-([satb])2?$/)?.[1].toUpperCase() as ChoirVoice);
    const range = meta.options.ensemble.ranges[key];
    if (!range) continue;
    part.range = [...range];
    if (part.role === 'lead') continue;
    const tied = stable(part);
    for (const note of part.notes) {
      if (
        !hasPitch(note) || !sounding(note) ||
        (note.midi >= range[0] && note.midi <= range[1]) ||
        tied.has(note.id) ||
        note.tieTo ||
        meta.locks?.some((l) => overlaps(note, (l.first - 1) * bar, l.last * bar))
      )
        continue;
      const pitch = note.midi;
      const next = allowed(project, part, note.start, end(note))
        .filter((m) => part.role !== 'bass' || !different(m, pitch))
        .sort(
          (a, b) =>
            Number(different(a, pitch)) - Number(different(b, pitch)) ||
            Math.abs(a - pitch) - Math.abs(b - pitch),
        )[0];
      if (next !== undefined) {
        note.midi = next;
        delete note.writtenPitch;
      }
    }
  }
  refreshReport(project);
}

function refreshReport(project: ScoreProject) {
  const meta = project.arrangement!;
  const report = inspectArrangement(project);
  const keep = meta.report.warnings.filter(
    (w) => !/超出设定音域|次较大跳进|存在重叠音|个连续乐句超过|处声部交叉|至少一个人声声部/.test(w),
  );
  meta.report = {
    ...report,
    changes: meta.report.changes,
    warnings: [...new Set([...report.warnings, ...keep])],
  };
}

// Operate only on complete, unprotected events, including the releases.
// A changed line is compared against the other voices over its entire duration.
export function reviseInPlace(project: ScoreProject, feedback: ArrangementFeedback) {
  const { first, last, kind, partId } = feedback;
  const meta = project.arrangement!;
  if (
    !Number.isInteger(first) ||
    first < 1 ||
    !Number.isInteger(last) ||
    last < first ||
    last > project.measures
  )
    throw Error('请选择编配内的完整小节。');
  const bar = beatsPerBar(project);
  const free = (n: NoteEvent) =>
    n.start >= (first - 1) * bar - eps &&
    end(n) <= last * bar + eps &&
    !meta.locks?.some((l) => overlaps(n, (l.first - 1) * bar, l.last * bar));
  const choir = parts(project);
  const targets = choir.filter((p) => (partId ? p.id === partId : p.role !== 'bass'));
  const solo = project.parts.filter((p) => p.role === 'lead').flatMap(p => p.notes);
  let changed = 0;
  for (const p of targets) {
    const tied = stable(p);
    const editable = (n: NoteEvent) =>
      free(n) &&
      !n.tieTo &&
      !n.slurTo &&
      !n.sourceTuplet &&
      !tied.has(n.id) &&
      !n.sourceRef &&
      n.origin !== 'manual';
    const notes = p.notes.filter(sounding).sort((a, b) => a.start - b.start);
    const removed = new Set<NoteEvent>();
    if (kind === 'empty') {
      const breath = Math.max(0.5, project.tempo / 180);
      let next = (first - 1) * bar;
      for (const chord of project.chords) {
        const from = Math.max((first - 1) * bar, chord.start);
        const to = Math.min(last * bar, chord.start + chord.duration, from + bar);
        if (
          from < next ||
          to - from < 1 ||
          !free({ start: from, duration: to - from } as NoteEvent) ||
          p.notes.some((n) => overlaps(n, from - breath, to + breath)) ||
          solo.filter((n) => sounding(n) && overlaps(n, from, to)).length > 3
        )
          continue;
        const active = choir.filter((q) => q.notes.some((n) => sounding(n) && overlaps(n, from, to)));
        if (active.length >= 3 || !active.length || p.role === 'bass') continue;
        const center = p.range ? (p.range[0] + p.range[1]) / 2 : 60;
        const midi = allowed(project, p, from, to).sort(
          (a, b) => Math.abs(a - center) - Math.abs(b - center),
        )[0];
        if (midi === undefined) continue;
        p.notes.push({
          id: newId('answer'),
          midi,
          start: from,
          duration: to - from,
          velocity: 0.54,
          lyric: 'Oo',
          origin: 'arranged',
        });
        changed++;
        next = to + bar;
      }
      p.notes.sort((a, b) => a.start - b.start);
      continue;
    }
    let prior: (typeof notes)[number] | undefined;
    let previousChange = -Infinity;
    for (const [i, n] of notes.entries()) {
      if (!editable(n)) {
        prior = n;
        continue;
      }
      if (
        kind === 'fragmented' &&
        prior &&
        editable(prior) &&
        Math.abs(end(prior) - n.start) < eps &&
        (n.duration < 1 || prior.duration < 1) &&
        !n.articulation &&
        !n.dynamic &&
        (prior.midi === n.midi ||
          (p.role !== 'bass' &&
            Math.abs(prior.midi - n.midi) <= 2 &&
            allowed(project, p, prior.start, end(n)).includes(prior.midi)))
      ) {
        prior.duration = end(n) - prior.start;
        removed.add(n);
        changed++;
        continue;
      }
      if (
        kind === 'busy' &&
        p.role !== 'bass' &&
        n.start - previousChange >= bar &&
        choir.filter(
          (q) => q !== p && q.notes.some((t) => sounding(t) && t.start <= n.start && end(t) >= end(n)),
        ).length >= 2 &&
        solo.some((t) => sounding(t) && overlaps(t, n.start, end(n))) &&
        choir.some(
          (q) =>
            q !== p &&
            q.notes.some((t) => sounding(t) && !different(t.midi!, n.midi) && overlaps(t, n.start, end(n))),
        ) &&
        notes.length > removed.size + 1
      ) {
        removed.add(n);
        previousChange = n.start;
        changed++;
        continue;
      }
      if (kind === 'difficult' || kind === 'harmony' || kind === 'repeated') {
        const [lo, hi] = p.range ?? [40, 77];
        const before = prior?.midi ?? n.midi,
          after = notes[i + 1]?.midi ?? n.midi;
        const cost = (m: number) =>
          Math.abs(m - before) + Math.abs(m - after) + Math.abs(m - (lo + hi) / 2) * 0.6;
        const repeated =
          i >= 2 &&
          ((n.midi === before && n.midi === notes[i - 2].midi) ||
            notes
              .slice(0, i)
              .some(
                (t) =>
                  t.midi === n.midi && Math.abs(n.start - t.start - bar) < eps && n.duration === t.duration,
              ));
        const choices = allowed(project, p, n.start, end(n)).filter(
          (m) => p.role !== 'bass' || !different(m, n.midi),
        );
        const change =
          kind === 'repeated'
            ? repeated && n.start - previousChange >= bar && n.duration >= 0.5
            : kind === 'harmony'
              ? !choices.includes(n.midi)
              : true;
        if (change) {
          const alt = choices
            .filter(
              (m) =>
                m !== n.midi &&
                (kind !== 'difficult' || cost(m) + 2 < cost(n.midi)) &&
                (kind !== 'repeated' || Math.max(Math.abs(m - before), Math.abs(m - after)) <= 5),
            )
            .sort((a, b) => cost(a) - cost(b))[0];
          if (alt !== undefined) {
            n.midi = alt;
            delete n.writtenPitch;
            previousChange = n.start;
            changed++;
          }
        }
      }
      prior = n;
    }
    p.notes = p.notes.filter((n) => !removed.has(n));
  }
  if (changed) {
    refreshReport(project);
    meta.report.changes.push(
      `第 ${first} 至 ${last} 小节按「${feedbackLabels[kind]}」调整了 ${changed} 处。`,
    );
  }
  return changed;
}

export function reviseArrangement(
  current: ScoreProject,
  feedback: ArrangementFeedback,
  other?: ScoreProject,
) {
  if (!current.arrangement || current.arrangement.options.preset !== 'solo-satb')
    throw Error('请先生成 Solo + SATB 编配。');
  const next = structuredClone(current);
  const meta = next.arrangement!;
  if (!reviseInPlace(next, feedback))
    throw Error('选段里没有可以安全调整的位置。请检查锁定范围，或扩大选段再试。');
  next.id = newId('arrangement');
  next.updatedAt = new Date().toISOString();
  meta.feedback = [...(meta.feedback ?? []), feedback];
  delete meta.preferred;
  meta.revision = Math.max(meta.revision ?? 1, other?.arrangement?.revision ?? 0) + 1;
  meta.decision = {
    reason: meta.report.changes.at(-1)!,
    considered: 1,
    preview: listeningWindow(next, feedback),
  };
  const errors = validateProject(next);
  if (errors.length) throw Error(errors.join('；'));
  return { project: next, identical: false };
}
