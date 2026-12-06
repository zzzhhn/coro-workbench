import abcjs, { type AbcVisualParams } from 'abcjs';
import type { Selection } from '../lib/editor';
import { engraveStaffSymbols } from '../lib/engraveStaffSymbols';
import { alignEngravingArpeggios, alignEngravingNoteMarks, alignEngravingStaffNames, prepareEngravingTune } from '../lib/engraving';
import { beatsPerBar, toAbc, type AbcLayoutOptions } from '../lib/music';
import { setNoteEntryValue } from '../lib/noteInput';
import type { ScoreSystem } from '../lib/scorePlayhead';
import type { ScoreProject } from '../lib/types';
import { markSelectedChordTone, tagChordHeads } from './scoreChordHeads';

export interface EntryPreview {
  selection: Selection;
  duration: number;
  rest: boolean;
}

interface PreviewContext {
  notation: HTMLDivElement;
  systems: ScoreSystem[];
  project: ScoreProject;
  partIds?: string[];
  layout: AbcLayoutOptions;
  visual: AbcVisualParams;
  hideEmptyParts?: boolean;
}

/** Render only the existing system slots affected by the edit. Leave the live score,
 * its selection handlers, and the playback index attached to their original SVGs. */
export function showEntryPreview(preview: EntryPreview, context: PreviewContext): (() => void) | undefined {
  const { selection, duration, rest } = preview;
  const { notation, systems, project, partIds, layout, visual } = context;
  if (!systems.length || (partIds && !partIds.includes(selection.partId))) return;
  const partIndex = project.parts.findIndex(part => part.id === selection.partId);
  const notes = project.parts[partIndex]?.notes;
  const original = notes?.find(item => item.id === selection.noteId);
  const note = original ?? selection.writtenRest;
  if (!notes || !note) return;
  const { project: edited, selection: inserted } = setNoteEntryValue(project, selection, duration, rest);
  if (edited === project) return;
  const editedId = inserted?.noteId ?? selection.noteId;

  const bar = beatsPerBar(project);
  const neighbours = original ? notes.filter(item => item.id === original.tieTo || item.tieTo === original.id) : [];
  const firstBeat = Math.min(note.start, ...neighbours.map(item => item.start));
  const endBeat = Math.max(note.start + Math.max(note.duration, duration), ...neighbours.map(item => item.start + item.duration));
  const firstBar = Math.floor((firstBeat + 1e-8) / bar) + 1;
  const lastBar = Math.ceil((endBeat - 1e-8) / bar);
  const first = systems.findIndex(system => system.lastBar >= firstBar);
  const nextSystem = systems.findIndex(system => system.firstBar > lastBar);
  const last = nextSystem < 0 ? systems.length - 1 : nextSystem - 1;
  if (first < 0 || last < first) return;

  // Include the preceding system as context so the first previewed line follows
  // the same clef/key/label repeat rules and lacks a duplicate tempo heading.
  const engraving = systems.slice(Math.max(0, first - 1), last + 1);
  const measureRange = { start: engraving[0].firstBar, end: engraving.at(-1)!.lastBar };
  const result = toAbc(edited, partIds, {
    ...layout,
    measureRange,
    systemContext: { starts: engraving.map(system => system.firstBar), measureRange: layout.measureRange },
  });
  const staging = document.createElement('div');
  staging.className = 'entry-preview-staging';
  staging.inert = true;
  staging.setAttribute('aria-hidden', 'true');
  notation.append(staging);
  try {
    const [tune] = abcjs.renderAbc(staging, result.abc, {
      ...visual,
      clickListener: undefined,
      afterParsing: parsed => prepareEngravingTune(parsed, result, context.hideEmptyParts),
    });
    const svgs = [...staging.querySelectorAll<SVGSVGElement>('svg')];
    const music = svgs.filter(svg => svg.querySelector('.abcjs-staff'));
    const rendered = new Map(result.systemMeasures?.map((firstBar, index) => [firstBar, music[index]]));
    alignEngravingStaffNames(svgs);
    alignEngravingArpeggios(svgs, tune, result);
    alignEngravingNoteMarks(svgs, tune, result);
    engraveStaffSymbols(svgs, tune, result, edited, measureRange);
    for (const item of tune?.getSelectableArray() ?? []) {
      const character = item.absEl?.abcelem?.startChar;
      const segment = character === undefined ? undefined : result.noteSegments?.[character];
      if (segment?.partId !== selection.partId || !segment.noteIds.includes(editedId) || !item.svgEl) continue;
      item.svgEl.classList.add('selected-note');
      tagChordHeads(item.svgEl, item.absEl.abcelem.pitches, segment.noteIds);
      markSelectedChordTone(item.svgEl, editedId);
      item.svgEl.setAttribute('data-entry-preview-start', String(segment.start));
      item.svgEl.setAttribute('data-entry-preview-duration', String(segment.duration));
    }
    if (!staging.querySelector('[data-entry-preview-start]')) return;
    const overlays: Array<{ source: SVGSVGElement; overlay: HTMLDivElement }> = [];
    for (const system of systems.slice(first, last + 1)) {
      const next = rendered.get(system.firstBar);
      if (!next || !system.svg.parentElement) continue;
      const base = system.svg.viewBox.baseVal;
      const view = next.viewBox.baseVal;
      next.setAttribute('viewBox', `${base.x} ${view.y} ${base.width} ${base.height}`);
      next.style.width = '100%';
      next.style.height = 'auto';
      if (system.svg.dataset.break) next.dataset.break = system.svg.dataset.break;
      const overlay = document.createElement('div');
      overlay.className = 'entry-preview-system';
      overlay.inert = true;
      overlay.setAttribute('aria-hidden', 'true');
      overlay.append(next);
      system.svg.after(overlay);
      system.svg.setAttribute('data-entry-preview-source', '');
      overlays.push({ source: system.svg, overlay });
    }
    return () => {
      for (const { source, overlay } of overlays) {
        source.removeAttribute('data-entry-preview-source');
        overlay.remove();
      }
    };
  } finally {
    staging.remove();
  }
}
