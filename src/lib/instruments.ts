import type { ScorePart } from './types';

export const playbackInstruments = [
  { program: 0, label: '钢琴', bank: 'acoustic_grand_piano' },
  { program: 4, label: '电钢琴', bank: 'electric_piano_1' },
  { program: 11, label: '颤音琴', bank: 'vibraphone' },
  { program: 12, label: '马林巴', bank: 'marimba' },
  { program: 14, label: '管钟', bank: 'tubular_bells' },
  { program: 19, label: '管风琴', bank: 'church_organ' },
  { program: 24, label: '尼龙吉他', bank: 'acoustic_guitar_nylon' },
  { program: 27, label: '清音电吉他', bank: 'electric_guitar_clean' },
  { program: 32, label: '原声贝斯', bank: 'acoustic_bass' },
  { program: 33, label: '指弹电贝斯', bank: 'electric_bass_finger' },
  { program: 40, label: '小提琴', bank: 'violin' },
  { program: 42, label: '大提琴', bank: 'cello' },
  { program: 47, label: '定音鼓', bank: 'timpani' },
  { program: 48, label: '弦乐合奏', bank: 'string_ensemble_1' },
  { program: 52, label: '合唱 Ah', bank: 'choir_aahs' },
  { program: 54, label: '流行人声', bank: 'pop_voice' },
  { program: 56, label: '小号', bank: 'trumpet' },
  { program: 57, label: '长号', bank: 'trombone' },
  { program: 60, label: '圆号', bank: 'french_horn' },
  { program: 65, label: '中音萨克斯', bank: 'alto_sax' },
  { program: 68, label: '双簧管', bank: 'oboe' },
  { program: 70, label: '巴松', bank: 'bassoon' },
  { program: 71, label: '单簧管', bank: 'clarinet' },
  { program: 73, label: '长笛', bank: 'flute' },
  { program: 81, label: '合成器主音', bank: 'lead_2_sawtooth' },
  { program: 89, label: '合成器铺底', bank: 'pad_2_warm' },
  { program: 98, label: '水晶合成器', bank: 'fx_3_crystal' },
] as const;

type Choice = { value: string; program: number; bank: string; label: string };
const drums = [
  { value: 'drums', bank: 'drums', label: '鼓组' },
  { value: 'vocal_percussion', bank: 'vocal_percussion', label: '口技' },
  { value: 'pop_vp', bank: 'pop_vp', label: '流行口技' },
];

/** Coro patches may share a GM fallback. Keep their explicit identity in the editor. */
export function playbackMenu(part: Pick<ScorePart, 'program' | 'instrument' | 'role'>) {
  const { program, instrument } = part;
  if (part.role === 'percussion') {
    const current = drums.find(d => d.bank === instrument)?.value ?? 'drums';
    return { current, options: drums.map(entry => ({ ...entry, program })) };
  }
  const current = instrument === 'pop_voice' ? instrument : String(program);
  const options: Choice[] = playbackInstruments.map(p => ({
    ...p, value: p.bank === 'pop_voice' ? p.bank : String(p.program),
  }));
  if (!options.some(p => p.value === current))
    options.push({ value: current, program, bank: instrument, label: 'GM ' + (program + 1) });
  return { current, options };
}
