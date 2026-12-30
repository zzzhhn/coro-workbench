import { writtenVoice } from './sungGrid';
import { placeSungWords } from './sungWords';
import { assignGroupResponse, groupMelody } from './groupResponse';
import { writtenChoirAnswer } from './writtenChoir';
import { arrangeIndependentParts, finishVocalDraft, inspectArrangement, recommendLeadPart } from './arrange';
import { applyFormCuts, remapFormSections, sourceMeasureNumbers } from './arrangementForm';
import { analyzeSong, explainDraft, listeningWindow, sounding, upperMelody } from './arrangementAdvisor';
import { fitRanges, reviseInPlace } from './arrangementFeedback';
import { validEnsemble } from './arrangementEngines';
import { recordingBasis, type RecordingBasis } from './recordingArrangement';
import { carriesReprise, currentVocalLayers } from './independentVocals';
import { currentOpeningPulses } from './recordingParts';
import { additionalSolo } from './vocalDelivery';
import { beatsPerBar, newId, validateProject } from './music';
import { audioLeadOwnership, heldLeadTrackId, leadNotesForPolicy, noEligibleLeadMessage, omitLeadInterval } from './leadOwnership';
import type { ArrangementOptions, MeasureLock, NoteEvent, ScoreProject } from './types';

interface Interval { start: number; end: number }
interface Alignment extends Interval { offset: number }

function union(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const interval of intervals.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ ...interval });
  }
  return merged;
}

/** Keep complete accepted events, including an attack or release outside the
 * barline. Newly generated notes may only sound in the remaining time. */
function restoreEvents<T extends {start: number; duration: number}>(old: T[], generated: T[], ranges: Interval[],
  prepare?: (event: T, kept: T[]) => T) {
  const kept = old.filter(n => ranges.some(r => n.start < r.end && n.start + n.duration > r.start));
  const reserved = union([...ranges, ...kept.map(n => ({ start: n.start, end: n.start + n.duration }))]);
  const result = structuredClone(kept);
  for (const n of generated) {
    let from = n.start;
    const end = from + n.duration;
    const append = (to: number) => {
      if (to <= from + 1e-8) return;
      const event = { ...n, start: from, duration: from === n.start && to === end ? n.duration : to - from };
      result.push(prepare ? prepare(event, kept) : event);
    };
    for (const r of reserved) {
      if (r.end <= from) continue;
      if (r.start >= end) break;
      append(r.start);
      from = Math.max(from, r.end);
      if (from >= end) break;
    }
    append(end);
  }
  return result.sort((a, b) => a.start - b.start);
}

function restoreNotes(old: NoteEvent[], generated: NoteEvent[], ranges: Interval[]) {
  let ids: Set<string> | undefined;
  return restoreEvents(old, generated, ranges, (event, kept) => {
    ids ??= new Set(kept.map(n => n.id));
    if (ids.has(event.id)) event.id = newId('note');
    ids.add(event.id);
    return event;
  });
}

// A copy assigns new event IDs. Compare the endpoints of ties and slurs
// within their part, not the random IDs or just the presence of a line.
export function musicalContent(project: ScoreProject) {
  return settingsKey(project.parts.map(p => {
    const index = new Map(p.notes.map((n, i) => [n.id, i]));
    const link = (id?: string) => id === undefined ? undefined : index.get(id) ?? id;
    // Same recording evidence can yield different sounding placements.
    const written = writtenVoice(project, p);
    return [p.id, p.program, p.instrument, p.clef,
      p.notes.map(({ id: _id, tieTo, slurTo, ...event }) => ({
        ...event, tieTo: link(tieTo), slurTo: link(slurTo),
      })),
      ...(written === p ? [] : [written.notes.map(n => [n.start, n.duration])])];
  }));
}

// A .coro round trip drops undefined switches and may reorder object keys.
function settingsKey(value: unknown) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k,item[k]])) : item);
}

/** Align only measures that refer to the same written source measure. */
function align(from: ScoreProject, to: ScoreProject): Alignment[] {
  const left = sourceMeasureNumbers(from), right = sourceMeasureNumbers(to);
  const bar = beatsPerBar(from);
  const target = new Map(right.flatMap((measure, i) => measure === null ? [] : [[measure, i] as const]));
  if (left.length === right.length && left.every((measure, i) => measure === right[i])) {
    return [{ start: 0, end: left.length * bar, offset: 0 }];
  }
  const result: Alignment[] = [];
  left.forEach((measure, i) => {
    const index = measure === null ? undefined : target.get(measure);
    if (index === undefined) return;
    const start = i * bar, end = start + bar, offset = (index - i) * bar;
    const last = result.at(-1);
    if (last && last.offset === offset && last.end === start) last.end = end;
    else result.push({ start, end, offset });
  });
  return result;
}

function projectEvents<T extends { start: number; duration: number }>(events: T[], alignment: Alignment[]): T[] {
  return events.flatMap(event => alignment.flatMap(({ start, end, offset }, i) => {
    const from = Math.max(start, event.start);
    const to = Math.min(end, event.start + event.duration);
    if (to <= from + 1e-8) return [];
    const complete = from === event.start && to === event.start + event.duration;
    const result = { ...event, start: from + offset, duration: complete ? event.duration : to - from };
    if (!complete && 'id' in result) {
      result.id = `${result.id}-mapped-${i}`;
      if (from > event.start && 'lyric' in result) delete result.lyric;
    }
    return [result];
  }));
}

function lockedEvents<T extends { start: number; duration: number }>(events: T[], ranges: Interval[]) {
  return events.filter(event => ranges.some(range => event.start < range.end && event.start + event.duration > range.start));
}

function projectRanges(ranges: Interval[], alignment: Alignment[]) {
  return projectEvents(ranges.map(({ start, end }) => ({ start, duration: end - start })), alignment)
    .map(({ start, duration }) => ({ start, end: start + duration }));
}

export function generateArrangementVersion(source: ScoreProject, options: ArrangementOptions, current?: ScoreProject, other?: ScoreProject) {
  const previous = current?.arrangement;
  const locks: MeasureLock[] = previous?.locks ?? [];
  const bar = beatsPerBar(source);
  const ranges = locks.map(lock => ({ start: (lock.first - 1) * bar, end: lock.last * bar }));
  const toSource = current && locks.length ? align(current, source) : undefined;
  const accepted = toSource && current ? lockedEvents([...current.chords, ...current.parts.flatMap(part =>
    part.notes.filter(note => note.midi !== null))], ranges) : [];
  const reserved = toSource ? projectRanges(union([...ranges, ...accepted.map(event =>
    ({ start: event.start, end: event.start + event.duration }))]), toSource) : [];
  if (options.ensemble && (!validEnsemble(options.ensemble) ||
      options.divisi?.some(v => options.ensemble![v] < 2) || (options.vpSourceId && !options.ensemble.VP)))
    throw Error('请核对团员人数，分部和人声打击乐需要有对应的歌手。');
  let next = arrangeIndependentParts(source, options, toSource
    ? { protectedSpans: reserved, priorMap: previous?.options.sourceInterludes === 'compact' ? previous.measureMap : undefined }
    : undefined);
  if (options.trimIntroBars) {
    const n = options.trimIntroBars;
    const map = sourceMeasureNumbers(next);
    if (!Number.isInteger(n) || n < 1 || n >= next.measures || map[n] !== n + 1 ||
        reserved.some(r => r.start < n*bar)) throw Error('前奏包含锁定小节或原谱已变化，请保留原谱长度。');
    if (next.parts.some(p => p.role === 'lead' && p.notes.some(m => sounding(m) && m.start < n*bar)))
      throw Error('缩短前奏会删去主唱，请保留原谱长度。');
    const meta = next.arrangement!;
    if (meta.report.leadOwnership?.intervals.some(interval =>
      interval.startBeat < n * bar && omitLeadInterval(interval, options.leadOwnershipPolicy)))
      throw new Error('缩短前奏会删去主唱归属待确认的段落。请保留该段供核对。');
    const trimmed = applyFormCuts(next,[{start:0,end:n*bar}],{leadPartId:'solo'});
    next = trimmed.project;
    next.arrangement = meta;
    meta.measureMap = map.slice(n);
    if (meta.plan) meta.plan.sections = remapFormSections(meta.plan.sections,trimmed.segments,bar);
    const message=source.source.kind==='audio' ? `前奏省去开头 ${n} 小节。` : `重复前奏省去前 ${n} 小节。`;
    meta.report = { ...inspectArrangement(next), changes:[...meta.report.changes, message] };
  }
  const draft = next.arrangement!;
  if (options.policy && !draft.measureMap) draft.measureMap = sourceMeasureNumbers(next);
  if (current && previous && locks.length) {
    if (options.engine === 'written-choir' && !!options.variant !== !!previous.options.variant) {
      const answer = writtenChoirAnswer(source);
      if (answer && locks.some(lock => lock.first <= answer.last && lock.last >= answer.first))
        throw Error('接唱句已锁定，请先解锁对应小节。');
    }
    if (current.key !== next.key || current.tempo !== next.tempo ||
        String(current.timeSignature) !== String(next.timeSignature) || previous.options.preset !== options.preset ||
        previous.options.transpose !== options.transpose || previous.options.leadPartId !== draft.options.leadPartId ||
        next.parts.length !== current.parts.length || next.parts.some(p => !current.parts.some(old => old.id === p.id)) ||
        (!previous.measureMap && current.measures !== source.measures))
      throw new Error('原谱的调、速度、小节或声部已改变。请先解除段落锁定，再用新设置编配。');
    const alignment = align(current, next);
    const mappedRanges = projectRanges(ranges, alignment);
    const covered = mappedRanges.reduce((sum, range) => sum + range.end - range.start, 0);
    if (Math.abs(covered - ranges.reduce((sum, range) => sum + range.end - range.start, 0)) > 1e-6)
      throw new Error('锁定小节包含与原谱无对应的手动小节。此锁定内容无法在重新编配后对齐。');
    const transfer = <T extends { start: number; duration: number }>(events: T[]) =>
      projectEvents(lockedEvents(events, ranges), alignment);
    next.chords = restoreEvents(transfer(current.chords), next.chords, mappedRanges);
    const heldLead = transfer(leadLine(current));
    // A handoff may move on a new take. The full release in the other
    // singer's locked line must also reserve that time in this one.
    const leadRanges = union([...mappedRanges, ...heldLead.map(n => ({start:n.start, end:n.start+n.duration}))]);
    for (const part of next.parts) {
      const old = current.parts.find(p => p.id === part.id)!;
      const relay = part.role === 'lead' && options.ensemble?.Solo === 2;
      const kept = transfer(old.notes);
      if (relay && options.vocalWriting === 'ensemble-2') {
        // Only the single tune moves between singers. A held countervoice
        // occupies its own singer, never the other singer's next attack.
        const base = restoreNotes(kept, part.notes.filter(n => !additionalSolo(n)), leadRanges);
        const partner = part.notes.filter(n => additionalSolo(n) &&
          !mappedRanges.some(r => n.start < r.end && n.start+n.duration > r.start) &&
          !base.some(m => n.start < m.start+m.duration && n.start+n.duration > m.start));
        part.notes = [...base, ...partner].sort((a,b)=>a.start-b.start);
      } else part.notes = restoreNotes(kept, part.notes, relay ? leadRanges : mappedRanges);
    }
    if (previous.sungGrid === 'vocal-sixteenth') draft.sungGrid = previous.sungGrid;
    draft.locks = mappedRanges.map(({ start, end }) => ({ first: Math.round(start / bar) + 1, last: Math.round(end / bar) }));
    const report = inspectArrangement(next);
    draft.report = { ...report, changes: draft.report.changes };
  }
  fitRanges(next);
  // Replay explicit revisions last so a requested rest stays a rest.
  next = finishVocalDraft(next, options);
  const meta = next.arrangement!;
  if (current && previous && JSON.stringify(sourceMeasureNumbers(current)) === JSON.stringify(sourceMeasureNumbers(next))
    && settingsKey(previous.options) === settingsKey(meta.options)) {
    if (previous.feedback) {
      for (const change of previous.feedback) reviseInPlace(next, change);
      meta.feedback = structuredClone(previous.feedback);
    }
    if (previous.decision) meta.decision = structuredClone(previous.decision);
  }
  if (options.assignGroupResponse && !locks.length && !previous?.feedback?.length &&
      !current?.parts.some(p=>p.notes.some(n=>n.origin==='manual'))) {
    const notice = assignGroupResponse(source, next);
    if (notice) {
      const changes = meta.report.changes.filter(line=>!line.startsWith('Solo 保留已选主旋律'));
      meta.report = { ...inspectArrangement(next), changes:[...changes, notice] };
    }
    else meta.report.warnings.push('群唱接句缺少适合的完整声部，保留 Solo。');
  }
  const identical = !!current && musicalContent(next) === musicalContent(current) &&
    next.tempo === current.tempo && next.key === current.key && next.measures === current.measures &&
    JSON.stringify(sourceMeasureNumbers(next)) === JSON.stringify(sourceMeasureNumbers(current)) &&
    String(next.timeSignature) === String(current.timeSignature) && JSON.stringify(next.chords) === JSON.stringify(current.chords);
  meta.revision = identical ? previous?.revision ?? 1 : 1 + Math.max(current ? previous?.revision ?? 1 : 0, other?.arrangement?.revision ?? 0);
  if (identical && current) {
    next.id = current.id;
    if (previous?.preferred) meta.preferred = true;
  }
  const errors = validateProject(next);
  if (errors.length) throw new Error(errors.join('；'));
  if (options.vocalWriting === 'ensemble-2') verifyDraft(source,next,current);
  return { project: next, identical };
}

// Change only the writing, never the requested line-up, key, lead or form.
function alternatives(o: ArrangementOptions) {
  const result = [o];
  // This writer already falls back per phrase. A whole-song switch to
  // classic would discard the harmony guide to reduce the rehearsal cost.
  if (o.engine === 'jazz-ballad' && o.balladPhrasing === 'vocal-layers') return result;
  if (o.engine === 'groove') {
    result.push({ ...o, bassDevelopment: undefined, bassContinuity: 'source' });
    result.push({ ...o, groovePhrasing:'pulse', sopranoDevelopment:'whole-song' });
  } else if (o.engine === 'jazz-ballad' && o.balladPhrasing === 'comping') {
    result.push({ ...o, balladPhrasing:'source-phrases' });
  } else if (o.engine === 'jazz-ballad' || o.engine === 'lyrical') {
    result.push({ ...o, balladPhrasing:o.balladPhrasing ? undefined : 'source-phrases' });
  } else if (o.engine === 'source-chant' || o.engine === 'open-chant') {
    result.push({ ...o, engine:o.engine === 'open-chant' ? 'source-chant' : 'open-chant' });
  } else if (!o.formPlan) result.push({ ...o, engine:'lyrical' });
  return result;
}

function verifyDraft(source: ScoreProject, project: ScoreProject, current?: ScoreProject) {
  const meta = project.arrangement!;
  const o = meta.options;
  const lead = source.parts.find(p => p.id === o.leadPartId)!;
  const material = { ...lead, notes: leadNotesForPolicy(source, lead.id, o.leadOwnershipPolicy) };
  const bar = beatsPerBar(source);
  const map = sourceMeasureNumbers(project);
  if (o.vocalWriting === 'ensemble-2') {
    const evidence = currentVocalLayers(source,material).filter(p => p.kind === 'duet')
      .flatMap(p => {
        const held = p.branch === 'stereo' || carriesReprise(source, material, p);
        return p.notes.map(n => ({ ...n, held }));
      });
    const opening = currentOpeningPulses(source, Math.min(...material.notes.map(n => n.start)));
    const unused = new Map(opening?.pulses.map(c => [c.start, c.duration]));
    const seen = new Set<string>();
    for (const part of project.parts.filter(p => p.role === 'lead')) {
      for (const n of part.notes.filter(additionalSolo)) {
        if (meta.locks?.some(l => n.start < l.last*bar && n.start+n.duration > (l.first-1)*bar)) continue;
        const i = Math.floor(n.start/bar);
        const measure = map[i];
        if (!measure) throw Error('领唱交接处缺少对应的原谱小节。');
        const at = n.start + (measure-1-i)*bar;
        if (n.vocalTask === 'opening-call') {
          if (n.origin !== 'arranged' || n.sourceRef !== undefined || n.vocalDelivery !== 'spoken' ||
              !sounding(n) || unused.get(at) !== n.duration)
            throw Error('前奏反拍与录音节奏不一致，请核对领唱交接。');
          unused.delete(at);
          continue;
        }
        const event = evidence.find(e => e.id === n.sourceRef);
        if (!event || seen.has(event.id) || !sounding(n) || event.held !== (n.vocalTask === 'recorded-lead') ||
            n.midi !== event.midi + o.transpose || n.vocalDelivery === 'spoken' ||
            Math.abs(at - event.start) > 1e-5 ||
            Math.abs(n.duration - event.duration) > 1e-5)
          throw Error('叠唱与录音候选不一致，请核对声线和位置。');
        seen.add(event.id);
      }
    }
  }
  const line = o.vocalSplit || o.upperMelody ? upperMelody(material) : material.notes;
  const keep = (n: NoteEvent) => !(o.omitNarrationAfter !== undefined && n.start >= o.omitNarrationAfter * bar &&
    n.vocalDelivery === 'spoken' && n.origin === 'transcribed');
  let expected: NoteEvent[] = line.filter(keep).filter(sounding).map(n => {
    const i = Math.floor(n.start/bar);
    const slot = map.indexOf(i+1);
    if (slot < 0) throw Error('缩短段落会删去主唱，请保留原谱长度。');
    return { ...n, midi:n.midi + o.transpose, start:n.start + (slot-i)*bar };
  });
  // Project suggested text onto the original line before restoring locked edits.
  placeSungWords(source, project, lead.id, expected);
  if (current?.arrangement?.locks?.length && meta.locks?.length) {
    const rangeOf = (lock: MeasureLock) => ({ start: (lock.first - 1) * bar, end: lock.last * bar });
    const accepted = lockedEvents(leadLine(current), current.arrangement.locks.map(rangeOf));
    expected = restoreEvents(projectEvents(accepted, align(current, project)), expected, meta.locks.map(rangeOf));
  }
  expected = expected.filter(sounding).sort((a,b)=>a.start-b.start);
  const actual = [...leadLine(project), ...groupMelody(source, project)].filter(sounding).sort((a,b)=>a.start-b.start);
  if (expected.length !== actual.length || expected.some((n,i) => n.midi !== actual[i].midi || n.vocalDelivery !== actual[i].vocalDelivery ||
      Math.abs(n.start-actual[i].start)>1e-5 || Math.abs(n.duration-actual[i].duration)>1e-5 ||
      (n.lyric ?? '') !== (actual[i].lyric ?? ''))) throw Error('主旋律与原谱未对齐，请先确认主旋律声部。');
  for (const p of project.parts) {
    let until = -Infinity;
    for (const n of p.notes.filter(sounding).sort((a,b) => a.start-b.start)) {
      if (n.start < until-1e-5 || n.start+n.duration>project.measures*bar+1e-5 || n.duration<=0)
        throw Error(`${p.shortName} 出现重叠或越界音，请检查声部与段落设置。`);
      until = n.start+n.duration;
    }
  }
  if (current?.arrangement?.locks?.length && !meta.locks?.length) throw Error('编配未能保留锁定范围。');
}

// Preserve the complete source line even when it is singing an answer.
// Recorded overlays and newly written calls have separate checks above.
function leadLine(project: ScoreProject) {
  // Include an intact transcribed answer passed to a section singer in
  // the same pitch, clock and lyric comparison as the rest of the solo.
  return project.parts.flatMap(p => p.role === 'lead' ? p.notes :
    (p.role === 'harmony' && !p.muted && p.volume > 0) ? p.notes.filter(n =>
      n.vocalTask==='lead-response' && n.origin==='transcribed' && n.sourceRef) : [])
    .filter(n => project.arrangement?.options.vocalWriting !== 'ensemble-2' || !additionalSolo(n));
}

// Rank comparable performances locally. A small difference in note density is
// insufficient evidence to discard the source-backed musical recommendation.
function rehearsalCost(project: ScoreProject) {
  const report = project.arrangement!.report;
  const melody = leadLine(project).filter(sounding);
  const onsets = new Set(melody.map(n => Math.round(n.start*48)));
  let cost = report.ranges.reduce((total,r)=>total+r.violations*10,0)
    + (report.breathing ?? []).reduce((total,r)=>total+r.phrasesOverTarget*2,0);
  for (const p of project.parts.filter(p => p.role === 'bass' || p.role === 'harmony')) {
    const notes = p.notes.filter(sounding);
    if (!notes.length) { cost += 40; continue; }
    let echoes = 0;
    for (const [i,n] of notes.entries()) {
      if (n.duration*60/project.tempo < .16) cost += .5;
      if (onsets.has(Math.round(n.start*48))) echoes++;
      if (i && Math.abs(n.midi-notes[i-1].midi) > 9) cost++;
      if (i>=3 && [1,2,3].every(d => notes[i-d].midi===n.midi && notes[i-d].duration===n.duration)) cost+=.12;
      if (!n.vocalDelivery && melody.some(m => !m.vocalDelivery && m.start < n.start+n.duration && m.start+m.duration > n.start &&
        Math.abs(m.midi-n.midi)===1)) cost+=.6;
    }
    cost += Math.max(0, echoes/notes.length - .75)*8;
  }
  return cost;
}

// A quieter arrangement can pass more rehearsal checks just by omitting
// the bass motif. Compare attacks once, in source time, without rewarding
// several people singing the same attack or a busier hi-hat pattern.
function missedAccents(p: ScoreProject, band: RecordingBasis) {
  const map = sourceMeasureNumbers(p);
  const audible = new Set(map);
  const clock = (n: NoteEvent) => ((map[Math.floor(n.start/4)] ?? NaN)-1)*4 + n.start%4;
  const entries = p.parts.filter(v=>v.role==='bass'||v.role==='harmony'||v.role==='percussion')
    .flatMap(v=>v.notes.filter(sounding).map(n=>({ at:clock(n), midi:n.midi, role:v.role })));
  const kept = (t:number)=>audible.has(Math.floor(t/4)+1);
  const tolerance = p.tempo*.08/60;
  const shift = p.arrangement!.options.transpose;
  const low = entries.filter(e=>e.role==='bass');
  const lost = band.bass?.notes.filter(sounding).filter(n=>kept(n.start) && n.duration>=.5 &&
    !low.some(e=>Math.abs(e.at-n.start)<=tolerance && (e.midi-n.midi-shift)%12===0)).length ?? 0;
  const offbeats = [...band.accents.keys()].filter(t=>kept(t) && !Number.isInteger(t));
  return lost*.5 + offbeats.filter(t=>!entries.some(e=>Math.abs(e.at-t)<=tolerance)).length*.25;
}

export function generateRecommendedVersion(source: ScoreProject, options: ArrangementOptions, current?: ScoreProject, other?: ScoreProject) {
  if (options.preset !== 'solo-satb' || !options.policy) return generateArrangementVersion(source,options,current,other);
  const evidence = audioLeadOwnership(source);
  const requestedId = options.leadPartId ?? heldLeadTrackId(evidence) ?? (evidence && recommendLeadPart(source)?.id) ?? evidence?.partId;
  const lead = source.parts.find(p => p.id === requestedId);
  const notes = leadNotesForPolicy(source, requestedId, options.leadOwnershipPolicy);
  if (evidence && requestedId === evidence.partId && !notes.some(sounding))
    throw Error(noEligibleLeadMessage);
  if (!lead?.notes.some(sounding) || lead.role === 'percussion') throw Error('请先选择可用的主旋律。');
  const analysis = analyzeSong(source, { ...lead, notes });
  const band = options.engine==='groove' && options.groovePhrasing==='pulse'
    ? recordingBasis(source,lead) : undefined;
  const seen = new Set<string>();
  const candidates: Array<{ result: ReturnType<typeof generateArrangementVersion>; cost:number }> = [];
  let error: unknown;
  for (const [i,choice] of alternatives(options).entries()) {
    try {
      const result = generateArrangementVersion(source,choice,current,other);
      const p = result.project;
      if (choice.vocalWriting !== 'ensemble-2') verifyDraft(source,p,current);
      const fingerprint = musicalContent(p);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const fidelity = band?.driven && band.bass?.id === options.bassPartId ?
        missedAccents(p,band) : (i ? Math.max(2,p.measures*.08) : 0);
      candidates.push({ result, cost:rehearsalCost(p) + fidelity });
    } catch (e) {
      // An implementation error must not silently replace the recommended arrangement.
      if (e instanceof TypeError || e instanceof ReferenceError) throw e;
      error ??= e;
    }
  }
  if (!candidates.length) throw error ?? Error('未能生成可用的编配，请核对原谱。');
  const { result } = candidates.sort((a,b) => a.cost-b.cost)[0];
  const meta = result.project.arrangement!;
  meta.decision = { reason:explainDraft(meta.options,analysis), considered:candidates.length, preview:listeningWindow(result.project) };
  return result;
}
