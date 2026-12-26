import type { ArrangementSectionPlan, EnsembleProfile, RecordingIntro } from './types';

export function validRecordingIntro(value: RecordingIntro) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2048;
  return !!value && count(value.empty) && (value.repeat === undefined ? value.empty > 0 :
    !!value.repeat && count(value.repeat.first) && count(value.repeat.last) &&
    value.repeat.first > value.empty && value.repeat.last >= value.repeat.first);
}

export const sectionsSATB = ['S', 'A', 'T', 'B'] as const;
export function validEnsemble(value: unknown): value is EnsembleProfile {
  const p = value as EnsembleProfile;
  return !!p && (p.Solo === 1 || p.Solo === 2) && (p.VP === 1 || p.VP === 0)
    && (p.Bar === undefined || p.Bar === 0 || p.Bar === 1)
    && sectionsSATB.every(v => Number.isSafeInteger(p[v]) && p[v] >= 1 && p[v] <= 99)
    && (p.ranges === undefined || (!!p.ranges && typeof p.ranges === 'object' && !Array.isArray(p.ranges)
      && Object.entries(p.ranges).every(([key, range]) => ['Solo', 'Bar', ...sectionsSATB].includes(key)
        && Array.isArray(range) && range.length === 2 && range.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 127)
        && range[0] < range[1])));
}

/** Stable project-format keys shared by import, the workbench and auditions. */
export const arrangementMethods = {
  'written-choir': '沿用原编配',
  v2: '合唱配和声',
  'source-chant': '源谱吟唱',
  'open-chant': '舒展吟唱',
  lyrical: '乐句渐进',
  'jazz-ballad': '爵士抒情',
  groove: '低音律动',
} as const;
export type ArrangementEngine = keyof typeof arrangementMethods;


/** A source may have been extended or shortened since the sections were marked. */
export function validWrittenSections(sections: unknown, measures?: number): sections is ArrangementSectionPlan[] {
  if (!Array.isArray(sections) || !sections.length || sections.length > 2048) return false;
  let next = 1;
  for (const section of sections) {
    if (!section || section.startBar !== next || !Number.isSafeInteger(section.bars) || section.bars < 1
      || typeof section.id !== 'string' || !section.id || typeof section.label !== 'string' || !section.label.trim()
      || !['intro', 'verse', 'prechorus', 'chorus', 'bridge', 'interlude', 'outro'].includes(section.kind)
      || ![1, 2, 3, 4, 5].includes(section.energy)
      || !['bell', 'pad', 'sparse', 'rhythm', 'answer', 'lyric'].includes(section.texture)
      || !['sustain', 'pulse', 'groove'].includes(section.bass)) return false;
    next += section.bars;
  }
  return next <= 2049 && (measures === undefined || next === measures + 1);
}
