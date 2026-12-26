import { arrangementMethods } from '../lib/arrangementEngines';
import { LockSimple, Sparkle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import type { ScoreProject } from '../lib/types';
import { chantSourceOptions } from '../lib/arrangeSourceChant';
import { comparisonWindow } from '../lib/arrangementAdvisor';
import './arrangement-controls.css';
import { VersionSwitch } from './rehearsal/VersionSwitch';

export default function ArrangementVersionBar({
  source,
  current,
  previous,
  onSwitch,
  onEditLocks,
  onVariant,
  onAdjust,
  onListen,
  onKeep,
}: {
  source: ScoreProject;
  current: ScoreProject;
  previous?: ScoreProject;
  onSwitch: () => void;
  onEditLocks?: () => void;
  onVariant?: () => void;
  onAdjust?: () => void;
  onListen?: () => void;
  onKeep?: () => void;
}) {
  const arrangement = current.arrangement;
  const clip = useMemo(()=>comparisonWindow(current,previous),[current,previous]);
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
  const kept = options.engine === 'written-choir';
  const harmony = kept ? '原谱分部' : options.grooveHarmony === 'source-plan' ? '原谱伴奏逐拍和声' : sourceChant
    ? options.accompanimentIds?.length ? options.accompanimentIds.map(sourceName).join('、') : '未记录'
    : source.chords.length ? '源谱和弦' : '按段落推断';
  const groove = options.preset === 'solo-satb' && options.engine === 'groove';
  const grooveBass = groove ? source.parts.find(p => p.id === options.bassPartId && p.id !== options.leadPartId)
    ?? source.parts.find(p => p.role === 'bass' && p.id !== options.leadPartId) : undefined;
  const bass = kept ? source.parts.filter(p=>p.role==='bass').map(p=>p.name).join('、') || '无独立低音'
    : sourceChant && options.bassPartId ? sourceName(options.bassPartId) : grooveBass?.name ?? '按和弦配音';
  const cues = groove ? source.parts.filter(p => p.role === 'instrument' && p.id !== grooveBass?.id
    && p.id !== options.leadPartId && options.accompanimentIds?.includes(p.id)) : [];
  const locks = arrangement.locks ?? [];
  const revisions = previous?.arrangement ? [current, previous].sort((a, b) =>
    (a.arrangement!.revision ?? 1) - (b.arrangement!.revision ?? 1) || a.id.localeCompare(b.id)
  ).map(p => ({
    value: p.id,
    label: `V${p.arrangement!.revision ?? 1}${revision === otherRevision ? ` · ${p.title}` : ''}${p.arrangement!.preferred ? ' · 已选用' : ''}`,
  })) : [];
  const method = [
    arrangementMethods[options.engine ?? 'v2'],
    kept && (options.variant ? '错开重复句的换音' : '原样保留'),
    groove && options.groovePhrasing && '随乐句变化',
    groove && options.grooveHarmony === 'written-blocks' && '键盘与低音确认小节内换和弦',
    groove && options.grooveHarmony === 'source-plan' && '原谱伴奏逐拍和声',
    groove && options.harmonyColours === 'printed' && '内声部唱出伴奏色彩音',
    groove && options.harmonyColours === 'open' && '色彩音避开与三音成半音',
    groove && options.sopranoEnsemble === 'choir' && '女高随合唱入拍',
    groove && options.harmonyTexture === 'colored' && '内声部随和弦换字',
    groove && options.bassContinuity === 'chord' && '低音补满和弦空档',
    groove && options.bassDevelopment === 'phrase' && '重复低音随乐句变化',
    groove && options.sopranoRelay && options.divisi?.includes('S') && 'S2 接唱伴奏动机',
    groove && options.grooveEndBar && `唱至第 ${options.grooveEndBar} 小节`,
    options.omitNarrationAfter && '已省略片尾旁白',
    groove && options.vocalSplit === 'upper' && options.divisi?.includes('S') && 'Solo 上声线，S2 与合唱接叠唱',
    options.balladPhrasing === 'vocal-layers' && '错拍低音与分层和声',
    options.balladPhrasing === 'phrase-groups' && '按乐句分组伴唱',
    options.balladPhrasing === 'comping' && '弱拍和弦与接唱',
    options.balladPhrasing === 'source-phrases' && (options.engine === 'jazz-ballad' || options.engine === 'lyrical') && '随伴奏分句',
    sourceChant && options.variant && `变体 ${options.variant}`,
  ].filter(Boolean).join(' · ');

  return (
    <section className="arrangement-version-bar" aria-label="编配版本与试听">
      <div className="arrangement-version-info">
        <strong className="arrangement-version-heading">{arrangement.preferred ? '已选用' : isLatest ? '当前编配' : '上一版编配'} <span>V{revision}</span></strong>
        <details className="arrangement-version-details">
          <summary title="版本详情" aria-label={`版本详情，${method}`}>{arrangementMethods[options.engine ?? 'v2']}</summary>
          <dl className="arrangement-version-sources">
            {arrangement.decision && <div><dt>写法</dt><dd>{arrangement.decision.reason}</dd></div>}
            <div><dt>试听重点</dt><dd>第 {clip.first} 至 {clip.last} 小节</dd></div>
            {arrangement.report.warnings.slice(0,2).map((w,i)=><div key={i}><dt>试唱时留意</dt><dd>{w}</dd></div>)}
            {options.ensemble && <div><dt>团员</dt><dd>Solo 1 · {(['S','A','T','B','VP'] as const).map(v=>v+' '+options.ensemble![v]).join(' · ')}</dd></div>}
            <div><dt>编配方式</dt><dd>{method}</dd></div>
            {options.leadPartId && <div><dt>主旋律</dt><dd>{sourceName(options.leadPartId)}</dd></div>}
            <div><dt>和声</dt><dd>{harmony}</dd></div>
            <div><dt>低音</dt><dd>{bass}</dd></div>
            {arrangement.measureMap && source.measures!==current.measures && <div><dt>全曲长度</dt><dd>原谱 {source.measures} 小节，编配 {current.measures} 小节</dd></div>}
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
        {onListen && <button type="button" className="secondary-button" onClick={onListen}>试听重点</button>}
        {onAdjust && !kept && options.preset==='solo-satb' && <button type="button" className="secondary-button" onClick={onAdjust}>调整编配</button>}
        {previous?.arrangement && (
          <VersionSwitch versions={revisions} value={current.id}
            onChange={id => { if (id !== current.id) onSwitch(); }} />
        )}
        {previous?.arrangement && onKeep && !arrangement.preferred && <button type="button" className="secondary-button" onClick={onKeep}>保留此版</button>}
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
