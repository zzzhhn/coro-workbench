import type { ScorePart, ScoreProject } from './types';
import { choirGesture, type Span } from './choirGesture';
import { compingReplies } from './compingReplies';
import { answerSpaces } from './choirAnswers';
import { currentColours, type Colour } from './recordingColours';
import { answerMotifs } from './recordingMotif';
import { recordedLifts } from './recordingLift';
import { pocketBass } from './choirBass';
import { phraseLift } from './choirLift';
import { chantVoices } from './choirChant';

export function ensemblePhrasing(
  source: ScoreProject,
  p: ScoreProject,
  lead: ScorePart,
  bass: ScorePart,
  protect: Span[],
  ringing: Colour[] = [],
) {
  const { options } = p.arrangement!;
  const observation = source.source.analysis?.independentVocals;
  if (
    source.source.kind !== 'audio' ||
    observation?.version !== 'independent-vocals-1' ||
    observation.bpm !== source.tempo ||
    observation.partId !== lead.id ||
    observation.offsetSeconds !== source.source.analysis?.rhythm?.offsetSeconds ||
    p.tempo !== source.tempo
  )
    return;
  const guide = source.parts.find((v) => v.id === observation.backingPartId && v.role === 'harmony');
  if (
    !guide ||
    options.bassDevelopment ||
    options.sectionUnison === false ||
    options.trimIntroBars ||
    [lead, guide].some(
      (v) => v.roleSource === 'manual' || v.notes.some((n) => n.origin !== 'transcribed' || n.lyric),
    ) ||
    source.parts.some((v) => v.symbols?.some((m) => m.tool.startsWith('tempo-')))
  )
    return;
  const colours = currentColours(source, bass);
  if (!colours.size) return;
  const stage = choirGesture(p, protect);
  if (!stage.usable) return;
  compingReplies(source, p, stage, lead, guide, bass, colours);
  answerSpaces(source, p, stage, bass, lead, guide, colours);
  const lifts = recordedLifts(colours, lead, guide);
  const bassTurns = lifts.filter((l) => pocketBass(stage, l)).length;
  const woven = lifts.filter((l) => phraseLift(stage, l)).length;
  const responses = chantVoices(source, lead, stage, lifts);
  if (ringing.length) answerMotifs(p, stage, ringing);
  if (responses)
    p.arrangement!.report.changes.push('主唱连续唱短字时，在 ' + responses + ' 处根据上声部转音写了轮答。');
  if (woven)
    p.arrangement!.report.changes.push(
      '合唱跟随低音和伴奏的换和弦位置，为 ' + woven + ' 组乐句写了延音和轮答。',
    );
  if (bassTurns)
    p.arrangement!.report.changes.push(
      'Bass 按伴奏提前换和声，给 ' + bassTurns + ' 组重复乐句写了便于换气的收尾。',
    );
}
