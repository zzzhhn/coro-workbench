import { recommendLeadPart } from './arrange';
import { chantSourceOptions, defaultChantSelection } from './arrangeSourceChant';
import type { ArrangementEngine } from './arrangementEngines';
import { metronomeGrid } from './audio';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './types';

const pitched = (note: NoteEvent): note is NoteEvent & { midi: number } =>
  note.midi !== null && note.velocity > 0;

export const isSourceChant = (engine?: ArrangementEngine) =>
  engine === 'source-chant' || engine === 'open-chant';

const writtenLead = (part: ScorePart) => part.role === 'lead' && part.roleSource !== 'model';
const lyricCount = (part: ScorePart) => part.notes.filter(note => pitched(note) && note.lyric?.trim()).length;
const vocalProgram = (project: ScoreProject, part: ScorePart) =>
  part.program >= 52 && part.program <= 54 && (project.source.kind !== 'omr' ||
    /^(人声|主唱|声乐|voice|vocals?|solo|choir|soprano|alto|tenor)$/i.test(part.name.trim()));

export function arrangementLeadChoices(project: ScoreProject) {
  return project.parts.filter(part => part.role !== 'percussion' && part.notes.some(pitched));
}

export function preferredArrangementLead(project: ScoreProject) {
  const candidates = arrangementLeadChoices(project);
  const confirmed = candidates.filter(part => writtenLead(part) && part.roleSource === 'manual');
  if (confirmed.length) return recommendLeadPart({ ...project, parts: confirmed });

  if (project.source.kind !== 'audio') {
    // A PDF may label a written vocal staff as an instrument. Lyrics carry
    // more evidence than the piano patch or a generic imported track role.
    const singers = candidates.filter(part => lyricCount(part) >= 2);
    if (singers.length) return recommendLeadPart({ ...project, parts: singers });
    const vocalParts = candidates.filter(part => vocalProgram(project, part) && part.notes.filter(pitched).length >= 3);
    if (vocalParts.length === 1) return vocalParts[0];
  }
  return recommendLeadPart(project);
}

type MethodRecommendation = Pick<ArrangementOptions, 'engine' | 'accompanimentIds' | 'bassPartId' | 'sourceInterludes'>;

// A named part alone is insufficient: check for repeated chordal arrivals in
// sung bars, with the same accompaniment selection that the engine will use.
function writtenHarmonySupportsLead(project: ScoreProject, lead: ScorePart, sources: string[], bass: string) {
  const { measure: bar } = metronomeGrid(project);
  const leadBars = new Set(lead.notes.filter(pitched).map(note => Math.floor(note.start / bar)));
  const arrivals = new Map<number, Set<number>>();
  const bassBars = new Set<number>();

  for (const part of project.parts) {
    const selected = sources.filter(id => id === part.id || id.startsWith(`${part.id}::staff-`));
    if (!selected.length) continue;
    const firstStaff = part.notes.reduce((first, note) => Math.min(first, note.staff ?? Infinity),
      (part.staves ?? []).reduce((first, staff) => Math.min(first, staff.number), Infinity));
    for (const note of part.notes) {
      if (!pitched(note) || note.duration < 0.45) continue;
      const id = selected.includes(part.id) ? part.id : `${part.id}::staff-${note.staff ?? firstStaff}`;
      if (!selected.includes(id)) continue;
      const beat = Math.round(note.start * 16) / 16;
      const pitches = arrivals.get(beat) ?? new Set<number>();
      pitches.add(note.midi % 12);
      arrivals.set(beat, pitches);
      if (id === bass) bassBars.add(Math.floor(beat / bar));
    }
  }

  const supportedBars = new Set<number>();
  for (const [beat, pitches] of arrivals) {
    const measure = Math.floor(beat / bar);
    if (pitches.size >= 2 && leadBars.has(measure) && bassBars.has(measure)) supportedBars.add(measure);
  }
  const required = Math.min(leadBars.size, Math.max(2, Math.ceil(leadBars.size / 4)));
  return required > 0 && supportedBars.size >= required;
}

export function recommendArrangementMethod(project: ScoreProject, lead?: ScorePart): MethodRecommendation {
  if (!lead || project.source.kind === 'audio' ||
    (!writtenLead(lead) && !vocalProgram(project, lead) && lyricCount(lead) < 2)) return {};

  const selection = defaultChantSelection(project, lead.id);
  const sourceHarmony = !!selection.bassPartId && writtenHarmonySupportsLead(
    project, lead, selection.accompanimentIds, selection.bassPartId,
  );
  const { step: pulse } = metronomeGrid(project);
  // Long sung backing is the first choice for a ballad with a real score.
  if (project.tempo / pulse <= 84) {
    return sourceHarmony ? { engine: 'source-chant', ...selection, sourceInterludes: 'compact' } : {};
  }

  const bass = arrangementLeadChoices(project).find(part => part.id !== lead.id && part.role === 'bass');
  if (bass && (sourceHarmony || project.chords.some(chord => chord.pitches.length))) {
    return { engine: 'groove', bassPartId: bass.id };
  }
  return {};
}

export function initialArrangementOptions(
  project: ScoreProject, recommended: ScorePart | undefined, previous?: ArrangementOptions, locked?: boolean,
): ArrangementOptions {
  const defaults: ArrangementOptions = {
    preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: false, transpose: 0,
    leadPartId: recommended?.id,
  };
  if (!previous) return { ...defaults, ...recommendArrangementMethod(project, recommended) };

  const leadPartId = locked || arrangementLeadChoices(project).some(part => part.id === previous.leadPartId)
    ? previous.leadPartId : previous.leadPartId ? recommended?.id : recommendLeadPart(project)?.id;
  const selection = previous.preset === 'solo-satb' && isSourceChant(previous.engine) && !previous.accompanimentIds?.length
    ? defaultChantSelection(project, leadPartId) : undefined;
  return { ...defaults, ...previous, ...selection, bassPartId: previous.bassPartId ?? selection?.bassPartId, leadPartId };
}

export function changeArrangementMethod(
  options: ArrangementOptions, method: MethodRecommendation,
): ArrangementOptions {
  return {
    ...options,
    engine: method.engine,
    accompanimentIds: method.accompanimentIds,
    bassPartId: method.bassPartId,
    sourceInterludes: method.sourceInterludes,
    formPlan: undefined,
    variant: isSourceChant(method.engine) && isSourceChant(options.engine) ? options.variant : undefined,
  };
}

export function changeArrangementLead(
  project: ScoreProject, options: ArrangementOptions, lead: ScorePart, followRecommendation: boolean,
): ArrangementOptions {
  const next = { ...options, formPlan: undefined, leadPartId: lead.id };
  // Solo-specific options can be kept while previewing another ensemble preset.
  if (options.preset !== 'solo-satb') return next;
  if (followRecommendation) return changeArrangementMethod(next, recommendArrangementMethod(project, lead));

  if (isSourceChant(options.engine)) {
    const sources = chantSourceOptions(project, lead.id);
    const compatible = sources.filter(source => options.accompanimentIds?.includes(source.id));
    if (!compatible.length) return { ...next, ...defaultChantSelection(project, lead.id) };
    return {
      ...next,
      accompanimentIds: compatible.map(source => source.id),
      bassPartId: compatible.some(source => source.id === options.bassPartId) ? options.bassPartId : compatible.at(-1)?.id,
    };
  }
  if (options.engine !== 'groove') return next;
  return {
    ...next,
    accompanimentIds: options.accompanimentIds?.filter(id => id !== lead.id),
    bassPartId: options.bassPartId === lead.id ? undefined : options.bassPartId,
  };
}
