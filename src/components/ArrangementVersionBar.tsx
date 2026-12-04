import { arrangementMethods } from '../lib/arrangementEngines';
import { ArrowsLeftRight, LockSimple, Sparkle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import type { ScoreProject } from '../lib/types';
import { chantSourceOptions } from '../lib/arrangeSourceChant';
import './arrangement-controls.css';

export default function ArrangementVersionBar({
  source,
  current,
  previous,
  onSwitch,
  onEditLocks,
  onVariant,
}: {
  source: ScoreProject;
  current: ScoreProject;
  previous?: ScoreProject;
  onSwitch: () => void;
  onEditLocks?: () => void;
  onVariant?: () => void;
}) {
  const arrangement = current.arrangement;
  const candidates = useMemo(() => chantSourceOptions(source, arrangement?.options.leadPartId),
    [source, arrangement?.options.leadPartId]);
  if (!arrangement) return null;

  const revision = arrangement.revision ?? 1;
  const otherRevision = previous?.arrangement?.revision ?? 1;
  const isLatest = !previous || revision >= otherRevision;
  const options = arrangement.options;
  const sourceChant = options.preset === 'solo-satb' && (options.engine === 'source-chant' || options.engine === 'open-chant');
  const sourceName = (id: string) => candidates.find((candidate) => candidate.id === id)?.label
    ?? source.parts.find(part => part.id === id)?.name ?? '来源声部已不可用';
  const harmony = sourceChant
    ? options.accompanimentIds?.length ? options.accompanimentIds.map(sourceName).join('、') : '未记录'
    : source.chords.length ? '源谱和弦' : '按段落推断';
  const groove = options.preset === 'solo-satb' && options.engine === 'groove';
  const grooveBass = groove ? source.parts.find(p => p.id === options.bassPartId && p.id !== options.leadPartId)
    ?? source.parts.find(p => p.role === 'bass' && p.id !== options.leadPartId) : undefined;
  const bass = sourceChant && options.bassPartId ? sourceName(options.bassPartId) : grooveBass?.name ?? '按和弦配音';
  const cues = groove ? source.parts.filter(p => p.role === 'instrument' && p.id !== grooveBass?.id
    && p.id !== options.leadPartId && options.accompanimentIds?.includes(p.id)) : [];
  const locks = arrangement.locks ?? [];
  const method = [
    arrangementMethods[options.engine ?? 'v2'],
    groove && options.groovePhrasing && '随乐句变化',
    groove && options.grooveHarmony === 'written-blocks' && '键盘与低音确认小节内换和弦',
    groove && options.grooveHarmony === 'source-plan' && '原谱伴奏逐拍和声',
    groove && options.harmonyColours === 'printed' && '内声部唱出伴奏色彩音',
    groove && options.harmonyColours === 'open' && '色彩音避开与三音成半音',
    groove && options.sopranoEnsemble === 'choir' && '女高随合唱入拍',
    groove && options.harmonyTexture === 'colored' && '内声部随和弦换字',
    groove && options.bassContinuity === 'chord' && '低音补满和弦空档',
    options.balladPhrasing && (options.engine === 'jazz-ballad' || options.engine === 'lyrical') && '随伴奏分句',
    sourceChant && options.variant && `变体 ${options.variant}`,
  ].filter(Boolean).join(' · ');

  return (
    <section className="arrangement-version-bar" aria-label="编配版本与试听">
      <div className="arrangement-version-info">
        <strong className="arrangement-version-heading">{isLatest ? '当前编配' : '上一版编配'} <span>V{revision}</span></strong>
        <details className="arrangement-version-details">
          <summary title="版本详情" aria-label={`版本详情，${method}`}>{arrangementMethods[options.engine ?? 'v2']}</summary>
          <dl className="arrangement-version-sources">
            <div><dt>编配方式</dt><dd>{method}</dd></div>
            {options.leadPartId && <div><dt>主旋律</dt><dd>{sourceName(options.leadPartId)}</dd></div>}
            <div><dt>和声</dt><dd>{harmony}</dd></div>
            <div><dt>低音</dt><dd>{bass}</dd></div>
            {arrangement.measureMap && <div><dt>全曲长度</dt><dd>原谱 {source.measures} 小节，编配 {current.measures} 小节</dd></div>}
            {options.vpSourceId && <div><dt>VP</dt><dd>{sourceName(options.vpSourceId)}</dd></div>}
            {!!options.divisi?.length && <div><dt>分部</dt><dd>{current.parts.filter(p => /^voice-[satb]2$/.test(p.id)).map(p => p.shortName).join('、') || '齐唱'}</dd></div>}
            {cues.length > 0 && <div><dt>动机</dt><dd>{cues.map(p => p.name).join('、')}</dd></div>}
          </dl>
          {locks.length > 0 && (
            <p className="arrangement-version-locks">
              <LockSimple size={13} aria-hidden="true" />
              <span>已锁定第 {locks.map((lock) => lock.first === lock.last ? `${lock.first}` : `${lock.first} 至 ${lock.last}`).join('、')} 小节</span>
            </p>
          )}
        </details>
      </div>
      <div className="arrangement-version-actions">
        {previous?.arrangement && (
          <button type="button" className="secondary-button" onClick={onSwitch} aria-label={`切换至${isLatest ? '上一版' : '当前版'} V${otherRevision} 试听`}>
            <ArrowsLeftRight size={15} aria-hidden="true" /> 试听 V{otherRevision}
          </button>
        )}
        {onEditLocks && (
          <button type="button" className="secondary-button" onClick={onEditLocks}>
            <LockSimple size={15} aria-hidden="true" /> 锁定选段
          </button>
        )}
        {sourceChant && onVariant && (
          <button type="button" className="secondary-button" onClick={onVariant}>
            <Sparkle size={15} aria-hidden="true" /> 生成变体
          </button>
        )}
      </div>
    </section>
  );
}
