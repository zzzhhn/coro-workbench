import { validLeadOwnership } from './leadOwnership';
import { isRecognizedLeadEvent } from './leadEventIdentity';
import { beatsPerBar } from './music';
import type { LeadOwnership, LeadOwnershipInterval, NoteEvent, ScoreProject } from './types';

const partId = 'game-vocals';

function indexedEvents(p: ScoreProject) {
  const meta = p.source.analysis?.leadEventAnchors;
  const part = p.parts.find(v => v.id === partId && v.role === 'lead');
  if (p.source.kind !== 'audio' || !part || meta?.version !== 'lead-event-anchors-1' || meta.partId !== partId ||
      typeof meta.uploadSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(meta.uploadSha256) ||
      !Array.isArray(meta.notes) || meta.notes.length > 100_000) return;
  const byId = new Map(part.notes.map(n => [n.id,n]));
  if (byId.size !== part.notes.length) return;
  const signature = new Map<string,string>(), unique = new Map<string, NoteEvent | undefined>();
  const span = new Map<string,{startMs:number; endMs:number}>();
  for (const n of meta.notes) {
    if (!n || typeof n.noteId !== 'string' || !n.noteId.length || n.noteId.length > 1000 || signature.has(n.noteId) ||
        !Number.isSafeInteger(n.midi) || n.midi < 0 || n.midi > 127 || !Number.isSafeInteger(n.startMs) ||
        !Number.isSafeInteger(n.endMs) || n.startMs < 0 || n.endMs <= n.startMs || n.endMs > 86_400_000) return;
    const key = `${n.startMs}:${n.endMs}:${n.midi}`;
    const note = byId.get(n.noteId);
    signature.set(n.noteId,key);
    span.set(n.noteId,n);
    // Deleted, edited or ambiguous events cannot carry a decision in either direction.
    unique.set(key, !unique.has(key) && note && isRecognizedLeadEvent(note) && note.midi === n.midi && note.velocity > 0 ? note : undefined);
  }
  return { hash:meta.uploadSha256, signature, unique, span };
}

/** Reapply only the listener's decisions, only to unchanged events in a fresh analysis of the exact upload. */
export function recallRepeatedLead(previous: ScoreProject, next: ScoreProject) {
  const unchanged = { project:next, count:0, reviewCount:0 };
  const prior = previous.source.analysis?.leadOwnership, existing = next.source.analysis?.leadOwnership;
  if (!validLeadOwnership(prior) || !prior.intervals.some(x => x.reason === 'listener-rejected' || x.reason === 'reanalysis-changed') ||
      (existing !== undefined && !validLeadOwnership(existing))) return unchanged;
  const from = indexedEvents(previous), to = indexedEvents(next);
  if (!from || !to || from.hash !== to.hash) return unchanged;
  const used = new Set(existing?.intervals.flatMap(x => x.reason === 'listener-rejected' ? x.noteIds : []));
  const extra: LeadOwnershipInterval[] = [];
  const unmatched = new Map<string,{startMs:number; endMs:number}>();
  let count = 0;
  const bar = beatsPerBar(next);
  for (const item of prior.intervals) {
    if (item.reason !== 'listener-rejected' && item.reason !== 'reanalysis-changed') continue;
    const noteIds = []; let startBeat = Infinity, endBeat = 0;
    for (const id of item.noteIds) {
      const key = from.signature.get(id);
      if (key === undefined || from.unique.get(key)?.id !== id) continue;
      const note = to.unique.get(key);
      if (item.reason === 'reanalysis-changed' || !note) { unmatched.set(id,from.span.get(id)!); continue; }
      if (used.has(note.id)) continue;
      noteIds.push(note.id); used.add(note.id);
      startBeat = Math.min(startBeat,note.start); endBeat = Math.max(endBeat,note.start+note.duration);
    }
    if (!noteIds.length) continue;
    count += noteIds.length;
    extra.push({reason:'listener-rejected',via:'identical-upload',startBeat,endBeat,firstBar:1+Math.floor(startBeat/bar),
      lastBar:Math.max(1,Math.ceil((endBeat-1e-6)/bar)),noteIds});
  }
  // Only the actual sung spans of changed, formerly rejected notes are under review, not whole bars.
  const spans: Array<{startMs:number; endMs:number}> = [];
  for (const row of [...unmatched.values()].sort((a,b)=>a.startMs-b.startMs)) {
    const last=spans[spans.length-1];
    if (last && row.startMs <= last.endMs) last.endMs=Math.max(last.endMs,row.endMs);
    else spans.push({startMs:row.startMs,endMs:row.endMs});
  }
  const alreadyReviewed = new Set(existing?.intervals.flatMap(x=>x.reason==='reanalysis-changed'?x.noteIds:[]));
  let pos=0, reviewCount=0;
  for (const [id,row] of [...to.span].sort((a,b)=>a[1].startMs-b[1].startMs)) {
    while (pos<spans.length && spans[pos].endMs<=row.startMs) pos++;
    if (pos===spans.length) break;
    if (row.endMs<=spans[pos].startMs || used.has(id) || alreadyReviewed.has(id)) continue;
    const n=to.unique.get(to.signature.get(id)!);
    if (!n || n.id!==id) continue;
    extra.push({reason:'reanalysis-changed',noteIds:[id],startBeat:n.start,endBeat:n.start+n.duration});reviewCount++;
  }
  if (!count && !reviewCount) return unchanged;
  const leadOwnership: LeadOwnership = {version:'lead-ownership-1',partId,intervals:[...(existing?.intervals ?? []),...extra]};
  if (!validLeadOwnership(leadOwnership)) return unchanged;
  return {project:{...next,source:{...next.source,analysis:{...next.source.analysis!,leadOwnership}}},count,reviewCount};
}

export function withoutRecalledLead(project: ScoreProject): ScoreProject {
  const ownership = project.source.analysis?.leadOwnership;
  if (!validLeadOwnership(ownership)) return project;
  const intervals = ownership.intervals.filter(i => i.reason !== 'reanalysis-changed' && (i.reason !== 'listener-rejected' || i.via !== 'identical-upload'));
  if (intervals.length === ownership.intervals.length) return project;
  return {...project,source:{...project.source,analysis:{...project.source.analysis!,leadOwnership:{...ownership,intervals}}},updatedAt:new Date().toISOString()};
}
