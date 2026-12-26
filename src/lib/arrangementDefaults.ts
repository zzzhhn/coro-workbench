import { recommendLeadPart } from './arrange';
import { audioLeadOwnership, heldLeadTrackId } from './leadOwnership';
import { chantSourceOptions, defaultChantSelection } from './arrangeSourceChant';
import type { ArrangementEngine } from './arrangementEngines';
import { metronomeGrid } from './audio';
import { recordingBasis } from './recordingArrangement';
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
  const held = heldLeadTrackId(audioLeadOwnership(project));
  if (held) return candidates.find(p => p.id === held);
  const confirmed = candidates.filter(part => writtenLead(part) && part.roleSource === 'manual');
  if (confirmed.length) return recommendLeadPart({ ...project, parts: confirmed });

  if (project.source.kind !== 'audio') {
    // A PDF may label a written vocal staff as an instrument. Lyrics carry
    // more evidence than the piano patch or a generic imported track role.
    const singers = candidates.filter(part => lyricCount(part) >= 2);
    if (singers.length) return recommendLeadPart({ ...project, parts: singers });
    const named = candidates.filter(part => /^(人声|主唱|声乐|主旋律|voice|vocals?|solo|lead vocal)$/i.test(part.name.trim()));
    if (named.length === 1 && named[0].notes.filter(pitched).length >= 3) return named[0];
    const vocalParts = candidates.filter(part => vocalProgram(project, part) && part.notes.filter(pitched).length >= 3);
    if (vocalParts.length === 1) return vocalParts[0];
  }
  return recommendLeadPart(project);
}

type MethodRecommendation = Pick<ArrangementOptions, 'engine' | 'accompanimentIds' | 'bassPartId' |
  'sourceInterludes' | 'groovePhrasing' | 'bassContinuity' | 'balladPhrasing'>;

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
  if (!lead) return {};
  if (project.source.kind === 'audio') {
    const band = recordingBasis(project, lead);
    if (!band) return {};
    if (band.driven && band.bass)
      return { engine: 'groove', bassPartId: band.bass.id, groovePhrasing: 'pulse', bassContinuity: 'source' };
    if (band.comping && band.bass) return { engine: 'jazz-ballad', balladPhrasing: 'phrase-groups' };
    return { engine: 'lyrical', balladPhrasing: 'source-phrases' };
  }
  if (!writtenLead(lead) && !vocalProgram(project, lead) && lyricCount(lead) < 2 &&
      !/^(人声|主唱|声乐|主旋律|voice|vocals?|solo|lead vocal)$/i.test(lead.name.trim())) return {};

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
  if (!previous) {
    const method = recommendArrangementMethod(project, recommended);
    // A first draft should already be the full one: on three different songs
    // these three options raised chord-tone coverage and removed every
    // semitone against the lead (see docs/PIPELINE.md, 2026-12-04). A saved
    // project keeps its own options — only a new arrangement gets them.
    return method.engine === 'groove'
      ? { ...defaults, harmonyTexture: 'colored', sopranoEnsemble: 'choir', bassContinuity: 'chord', ...method }
      : { ...defaults, ...method };
  }

  const leadPartId = locked || arrangementLeadChoices(project).some(part => part.id === previous.leadPartId)
    ? previous.leadPartId : previous.leadPartId ? recommended?.id : recommendLeadPart(project)?.id;
  const selection = previous.preset === 'solo-satb' && isSourceChant(previous.engine) && !previous.accompanimentIds?.length
    ? defaultChantSelection(project, leadPartId) : undefined;
  // Regenerating an older groove arrangement used to inherit its silent
  // defaults, so the same song kept producing the thin version forever.
  // An option nobody chose (undefined) now takes the full texture; an explicit
  // choice — 'plain', 'static', 'source' — is left alone.
  const inherited = previous.engine === 'groove' && previous.preset === 'solo-satb'
    ? {
        harmonyTexture: previous.harmonyTexture ?? 'colored' as const,
        sopranoEnsemble: previous.sopranoEnsemble ?? 'choir' as const,
        bassContinuity: previous.bassContinuity ?? 'chord' as const,
      }
    : {};
  return { ...defaults, ...previous, ...inherited, ...selection,
    bassPartId: previous.bassPartId ?? selection?.bassPartId, leadPartId };
}

export function changeArrangementMethod(
  options: ArrangementOptions, method: MethodRecommendation, full = method.engine === 'groove',
): ArrangementOptions {
  return {
    ...options,
    // Choosing the groove method also selects its full texture; choosing any
    // other method clears these groove-only options rather than leaking them.
    ...(full ? { harmonyTexture: 'colored' as const, sopranoEnsemble: 'choir' as const, bassContinuity: 'chord' as const }
      : { harmonyTexture: undefined, sopranoEnsemble: undefined, bassContinuity: undefined }),
    grooveHarmony: method.engine === 'groove' ? options.grooveHarmony : undefined,
    harmonyColours: method.engine === 'groove' ? options.harmonyColours : undefined,
    groovePhrasing: method.engine === 'groove' ? options.groovePhrasing : undefined,
    balladPhrasing: method.engine === 'jazz-ballad' || (method.engine === 'lyrical' && options.balladPhrasing === 'source-phrases')
      ? options.balladPhrasing : undefined,
    bassDevelopment: method.engine === 'groove' ? options.bassDevelopment : undefined,
    vocalSplit: method.engine === 'groove' ? options.vocalSplit : undefined,
    sopranoRelay: method.engine === 'groove' ? options.sopranoRelay : undefined,
    grooveEndBar: method.engine === 'groove' ? options.grooveEndBar : undefined,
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
  const next = { ...options, formPlan: undefined, recordingIntro: undefined, omitNarrationAfter: undefined, leadPartId: lead.id };
  // Solo-specific options can be kept while previewing another ensemble preset.
  if (options.preset !== 'solo-satb') return next;
  if (followRecommendation) {
    const method = recommendArrangementMethod(project, lead);
    return changeArrangementMethod(next, method, method.engine === 'groove');
  }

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
