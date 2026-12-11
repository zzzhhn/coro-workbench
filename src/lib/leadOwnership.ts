import { beatsPerBar } from './music';
import { resolvedBranchPhrases } from './confirmedBranch';
import { isRecognizedLeadEvent } from './leadEventIdentity';
import type { ArrangementOptions, ArrangementReport, LeadOwnership, LeadOwnershipInterval, NoteEvent, ScoreProject } from './types';

type LeadPolicy = ArrangementOptions['leadOwnershipPolicy'] | 'omit-unverified';

const version = 'lead-ownership-1';
const partId = 'game-vocals';
const sounding = (note: NoteEvent) => note.midi !== null && note.velocity > 0;

export const noEligibleLeadMessage = '主唱归属校对后没有可自动分配的音符，本次未生成主唱编配。请校对源谱或明确选择其他声部。';

export function validLeadOwnership(value: unknown): value is LeadOwnership {
  if (!value || typeof value !== 'object') return false;
  const evidence = value as LeadOwnership;
  if (evidence.version !== version || evidence.partId !== partId ||
      !Array.isArray(evidence.intervals) || evidence.intervals.length > 10000) return false;
  let noteReferences = 0;
  return evidence.intervals.every(interval => {
    if (!interval || !Number.isFinite(interval.startBeat) || !Number.isFinite(interval.endBeat) ||
        interval.startBeat < 0 || interval.endBeat <= interval.startBeat ||
        (interval.reason !== 'backing-dominant' && interval.reason !== 'competing-voices' && interval.reason !== 'reanalysis-changed' && interval.reason !== 'separator-disagreement' &&
          interval.reason !== 'listener-rejected' && interval.reason !== 'listener-track-held') ||
        !Array.isArray(interval.noteIds) || !interval.noteIds.length) return false;
    if (interval.reason === 'listener-rejected' && (!Number.isSafeInteger(interval.firstBar) ||
      !Number.isSafeInteger(interval.lastBar) || interval.firstBar < 1 ||
      interval.lastBar < interval.firstBar || interval.lastBar > 2048)) return false;
    noteReferences += interval.noteIds.length;
    return noteReferences <= 100000 && interval.noteIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 1000);
  });
}

export function audioLeadOwnership(project: ScoreProject) {
  const evidence = project.source.analysis?.leadOwnership;
  if (project.source.kind !== 'audio') return;
  if (validLeadOwnership(evidence) && evidence.intervals.length) return evidence;
  if (project.source.analysis?.confirmedBranchPhrases && (evidence === undefined || validLeadOwnership(evidence)))
    return {version,partId,intervals:[]} as LeadOwnership;
}

/** Park this take's recognized events, not the recording, the people or their future takes. */
export function setWholeLeadHold(project: ScoreProject, hold: boolean): ScoreProject {
  const analysis = project.source.analysis;
  const prior = analysis?.leadOwnership;
  if (prior !== undefined && !validLeadOwnership(prior)) throw Error('主唱归属核对数据无效。');
  const intervals = prior?.intervals ?? [];
  if (intervals.some(i => i.reason === 'listener-track-held') === hold) return project;
  const kept: LeadOwnershipInterval[] = intervals.filter(i => i.reason !== 'listener-track-held');
  if (hold) {
    const part = project.source.kind === 'audio' && project.parts.find(p => p.id === partId && p.role === 'lead');
    const notes = part && part.notes.filter(n => sounding(n) && isRecognizedLeadEvent(n));
    if (!notes || !notes.length) throw Error('没有可以停用的自动识别主线。');
    const startBeat = notes.reduce((a, n) => Math.min(a, n.start), Infinity);
    const endBeat = notes.reduce((a, n) => Math.max(a, n.start + n.duration), 0);
    kept.push({ reason: 'listener-track-held', startBeat, endBeat, noteIds: notes.map(n => n.id) });
  }
  const leadOwnership: LeadOwnership = {version, partId, intervals: kept};
  if (!validLeadOwnership(leadOwnership)) throw Error('主唱归属校对范围超过工程上限。');
  return {...project, updatedAt: new Date().toISOString(), source: {...project.source,
    analysis: {...(analysis ?? {transforms: []}), leadOwnership}}};
}

export function heldLeadTrackId(evidence?: LeadOwnership) {
  return evidence?.intervals.some(i => i.reason === 'listener-track-held') ? evidence.partId : undefined;
}

/** Mark an explicitly rejected range in source bars. Keep the full affected event IDs. */
export function markRejectedLeadRange(project: ScoreProject, firstBar: number, lastBar: number): ScoreProject {
  if (!Number.isSafeInteger(firstBar) || !Number.isSafeInteger(lastBar) ||
    firstBar < 1 || firstBar > lastBar || lastBar > project.measures)
    throw new Error('请选择原谱中的完整小节。');
  const part = project.source.kind === 'audio' && project.parts.find(p => p.id === partId && p.role !== 'percussion');
  if (!part) throw new Error('这份源谱没有可核对的 GAME 主唱声部。');
  const bar = beatsPerBar(project);
  const startBeat = (firstBar - 1) * bar;
  const endBeat = lastBar * bar;
  const noteIds = part.notes.filter(note => (note.origin !== 'manual' || isRecognizedLeadEvent(note)) && sounding(note) &&
    note.start < endBeat - 1e-6 && note.start + note.duration > startBeat + 1e-6)
    .map(note => note.id);
  if (!noteIds.length) throw new Error('这个范围没有可标记的识别主唱音符。');
  const analysis = project.source.analysis ?? { transforms: [] };
  if (analysis.leadOwnership !== undefined && !validLeadOwnership(analysis.leadOwnership))
    throw new Error('主唱归属核对数据无效。');
  const intervals = (analysis.leadOwnership?.intervals ?? []).filter(interval =>
    interval.reason !== 'listener-rejected' || interval.firstBar !== firstBar || interval.lastBar !== lastBar);
  intervals.push({ startBeat, endBeat, firstBar, lastBar, noteIds, reason: 'listener-rejected' });
  const leadOwnership: LeadOwnership = { version, partId, intervals };
  if (!validLeadOwnership(leadOwnership)) throw new Error('主唱归属核对范围超过项目上限。');
  // A later explicit rejection supersedes a previously selected line in this passage.
  const nextAnalysis={...analysis,leadOwnership};
  const confirmed=analysis.confirmedBranchPhrases;
  if (confirmed) {
    const phrases=confirmed.phrases.filter(p=>p.lastBar<firstBar || p.firstBar>lastBar);
    if (phrases.length) nextAnalysis.confirmedBranchPhrases={...confirmed,phrases}; else delete nextAnalysis.confirmedBranchPhrases;
  }
  return {
    ...project,
    source: { ...project.source, analysis: nextAnalysis },
    updatedAt: new Date().toISOString(),
  };
}

export function omitLeadInterval(interval: LeadOwnershipInterval, policy?: LeadPolicy) {
  return interval.reason === 'listener-rejected' || interval.reason === 'listener-track-held' || policy !== 'include-unverified';
}

function leadOwnershipCounts(intervals: LeadOwnershipInterval[]) {
  const listenerRejected = new Set<string>();
  const reviewOnly = new Set<string>();
  const trackHeld = new Set<string>();
  for (const interval of intervals) {
    const ids = interval.reason === 'listener-track-held' ? trackHeld : interval.reason === 'listener-rejected' ? listenerRejected : reviewOnly;
    for (const id of interval.noteIds) ids.add(id);
  }
  for (const id of listenerRejected) reviewOnly.delete(id);
  for (const id of trackHeld) reviewOnly.delete(id);
  return { listenerRejectedCount: listenerRejected.size, reviewOnlyCount: reviewOnly.size, heldTrackCount: trackHeld.size };
}

/** Resolve active disputes by note ID. The original evidence stays on the project
 * clock at recognition time; the effective ranges follow current note positions. */
export function leadOwnershipForPart(project: ScoreProject, selectedPartId?: string, policy?: LeadPolicy) {
  if (selectedPartId !== undefined && selectedPartId !== partId) return;
  const evidence = audioLeadOwnership(project);
  if (!evidence) return;
  const part = project.parts.find(candidate => candidate.id === partId && candidate.role !== 'percussion');
  if (!part) return;
  const modelNotes = new Map(part.notes.filter(note => (note.origin !== 'manual' || isRecognizedLeadEvent(note)) && sounding(note))
    .map(note => [note.id, note]));
  const noteIds = new Set<string>();
  const omittedNoteIds = new Set<string>();
  const intervals = evidence.intervals.flatMap((interval): LeadOwnershipInterval[] => {
    const activeIds = [...new Set(interval.noteIds.filter(id => modelNotes.has(id)))];
    if (!activeIds.length) return [];
    let startBeat = Infinity, endBeat = 0;
    for (const id of activeIds) {
      const note = modelNotes.get(id)!;
      noteIds.add(id);
      if (omitLeadInterval(interval, policy)) omittedNoteIds.add(id);
      startBeat = Math.min(startBeat, note.start);
      endBeat = Math.max(endBeat, note.start + note.duration);
    }
    return [{ ...interval, startBeat, endBeat, noteIds: activeIds }];
  }).sort((a, b) => a.startBeat - b.startBeat);
  const eligibleNotes = omittedNoteIds.size ? part.notes.flatMap(note => {
    if (omittedNoteIds.has(note.id)) return [];
    const unlinkTie = note.tieTo !== undefined && omittedNoteIds.has(note.tieTo);
    const unlinkSlur = note.slurTo !== undefined && omittedNoteIds.has(note.slurTo);
    if (!unlinkTie && !unlinkSlur) return [note];
    const kept = { ...note };
    if (unlinkTie) delete kept.tieTo;
    if (unlinkSlur) delete kept.slurTo;
    return [kept];
  }) : part.notes;
  let resolved;
  let choiceError:string|undefined;
  try {resolved=resolvedBranchPhrases(project,part,eligibleNotes);} catch(e) {choiceError=e instanceof Error?e.message:'分轨选择失效，请重新确认。';}
  return { part, intervals, noteIds, omittedNoteIds, eligibleNotes:choiceError?[]:resolved!.notes,
    branchPhrases:resolved?.applied??[], choiceError,...leadOwnershipCounts(intervals) };
}

export function leadNotesForPolicy(project: ScoreProject, leadId?: string, policy?: LeadPolicy): NoteEvent[] {
  const ownership=leadOwnershipForPart(project, leadId, policy);
  if (ownership?.choiceError) throw Error(ownership.choiceError);
  return ownership?.eligibleNotes
    ?? project.parts.find(part => part.id === leadId)?.notes
    ?? [];
}

export function leadOwnershipWarning(report: NonNullable<ArrangementReport['leadOwnership']>, hasLocks = false) {
  const { listenerRejectedCount, reviewOnlyCount, heldTrackCount } = leadOwnershipCounts(report.intervals);
  const warnings = [];
  if (heldTrackCount) warnings.push('这版自动提取的主线已整轨停用，不会换一条模型分轨来填空。');
  if (listenerRejectedCount) warnings.push(report.branchPhrases?.length
    ? `${listenerRejectedCount} 个明确否决的原识别音未交给 Solo。`
    : `${listenerRejectedCount} 个明确否决的识别音符已留作未分配。`);
  if (reviewOnlyCount) {
    warnings.push(report.policy === 'include-unverified'
      ? `按所选设置，${reviewOnlyCount} 个主唱归属待确认的识别音符参与了编配。`
      : `${reviewOnlyCount} 个主唱归属待确认的识别音符已留作未分配。`);
  }
  if (hasLocks) warnings.push('锁定段落沿用已接受的编配。');
  if (report.intervals.some(i => i.reason === 'separator-disagreement')) warnings.push('两套分离器对部分发音的主伴归属相反，不能据此指定歌手。');
  if (report.branchPhrases?.length) warnings.push(`采用了 ${report.branchPhrases.length} 段听者确认的分轨唱谱；不是自动判定主唱。`);
  warnings.push('请对照原录音试听。');
  return warnings.join('');
}
