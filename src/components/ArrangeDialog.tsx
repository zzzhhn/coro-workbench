import { useMemo, useState } from 'react';
import { ArrowRight, Check, MusicNotes } from '@phosphor-icons/react';
import Modal from './Modal';
import type { ArrangementOptions, ScoreProject } from '../lib/types';
import { recommendLeadPart } from '../lib/arrange';
import { unavailableArrangementMethod } from '../lib/arrangementEngines';
import { chantSourceOptions, defaultChantSelection } from '../lib/arrangeSourceChant';
import './workflows.css';

const presets = [
  {
    id: 'solo-satb',
    label: 'Solo + SATB',
    sub: '主唱 · 女高 · 女低 · 男高 · 男低',
  },
  {
    id: 'satb',
    label: '混声 SATB',
    sub: '女高 · 女低 · 男高 · 男低',
  },
  {
    id: 'ssaa',
    label: '女声 SSAA',
    sub: '女高 I · 女高 II · 女低 I · 女低 II',
  },
  {
    id: 'ttbb',
    label: '男声 TTBB',
    sub: '男高 I · 男高 II · 男低 I · 男低 II',
  },
] as const;

export default function ArrangeDialog({
  project,
  initialOptions,
  onClose,
  onArrange,
}: {
  project: ScoreProject;
  initialOptions?: ArrangementOptions;
  onClose: () => void;
  onArrange: (options: ArrangementOptions) => void;
}) {
  const leadChoices = useMemo(
    () =>
      project.parts.filter(
        (part) =>
          part.role !== 'percussion' && part.notes.some((note) => note.midi !== null && note.velocity > 0),
      ),
    [project],
  );
  const [options, setOptions] = useState<ArrangementOptions>(() => {
    const previous = initialOptions ?? project.arrangement?.options;
    const lead = leadChoices.find((part) => part.id === previous?.leadPartId) ?? recommendLeadPart(project);
    const chant = previous?.engine === 'source-chant' ? defaultChantSelection(project, lead?.id) : undefined;
    const usable =
      chant &&
      chantSourceOptions(project, lead?.id)
        .filter((option) => previous?.accompanimentIds?.includes(option.id))
        .map((option) => option.id);
    return {
      preset: 'solo-satb',
      style: 'pop',
      difficulty: 'medium',
      percussion: false,
      transpose: 0,
      ...previous,
      leadPartId: lead?.id,
      accompanimentIds: usable?.length ? usable : (chant?.accompanimentIds ?? previous?.accompanimentIds),
      bassPartId: previous?.bassPartId ?? chant?.bassPartId,
    };
  });
  const lead = leadChoices.find((part) => part.id === options.leadPartId);
  const chantOptions = useMemo(
    () => chantSourceOptions(project, options.leadPartId),
    [project, options.leadPartId],
  );
  const selectedSources = chantOptions.filter((option) => options.accompanimentIds?.includes(option.id));
  const bass = selectedSources.find((option) => option.id === options.bassPartId) ?? selectedSources.at(-1);
  const usesChant = options.preset === 'solo-satb' && options.engine === 'source-chant';
  const unavailableMethod = unavailableArrangementMethod(options);
  const defaultMethodSelected = options.engine === undefined || options.engine === 'v2';
  const supportedOptions = (): ArrangementOptions =>
    unavailableMethod
      ? {
          ...options,
          engine: undefined,
          groovePhrasing: undefined,
          sopranoPhrase: undefined,
          sopranoDevelopment: undefined,
          sopranoEnsemble: undefined,
          formPlan: undefined,
          variant: undefined,
          accompanimentIds: undefined,
          bassPartId: undefined,
        }
      : options;
  const updateLead = (leadPartId: string) => {
    const selection = defaultChantSelection(project, leadPartId);
    const compatible = chantSourceOptions(project, leadPartId).filter((option) =>
      options.accompanimentIds?.includes(option.id),
    );
    setOptions({
      ...options,
      leadPartId,
      accompanimentIds: compatible.length
        ? compatible.map((option) => option.id)
        : selection.accompanimentIds,
      bassPartId: compatible.length
        ? (compatible.find((option) => option.id === options.bassPartId) ?? compatible.at(-1))?.id
        : selection.bassPartId,
    });
  };
  const generate = () => {
    if (!lead || unavailableMethod || (usesChant && !bass)) return;
    onArrange(
      usesChant
        ? {
            ...options,
            accompanimentIds: selectedSources.map((option) => option.id),
            bassPartId: bass?.id,
          }
        : options,
    );
  };
  const settings = (
    <>
      <div className="arrange-fields">
        {leadChoices.length > 1 && (
          <label>
            主旋律来自
            <select value={options.leadPartId} onChange={(event) => updateLead(event.target.value)}>
              {leadChoices.map((part) => (
                <option key={part.id} value={part.id}>
                  {part.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          编配风格
          <select
            value={options.style}
            onChange={(event) =>
              setOptions({ ...options, style: event.target.value as ArrangementOptions['style'] })
            }
          >
            <option value="pop">流行 · 律动衬底</option>
            <option value="choral">合唱 · 连贯长音</option>
            <option value="jazz">爵士 · 延伸和声</option>
          </select>
        </label>
        <label>
          歌者难度
          <select
            value={options.difficulty}
            onChange={(event) =>
              setOptions({
                ...options,
                difficulty: event.target.value as ArrangementOptions['difficulty'],
              })
            }
          >
            <option value="easy">入门 · 简化节奏</option>
            <option value="medium">常规 · 平衡表现力</option>
            <option value="advanced">进阶 · 更丰富的织体</option>
          </select>
        </label>
        <label>
          整体移调
          <select
            value={options.transpose}
            onChange={(event) => setOptions({ ...options, transpose: Number(event.target.value) })}
          >
            {Array.from({ length: 25 }, (_, i) => i - 12)
              .concat(Math.abs(options.transpose) > 12 ? [options.transpose] : [])
              .sort((a, b) => a - b)
              .map((value) => (
                <option key={value} value={value}>
                  {value === 0 ? '原调' : `${value > 0 ? '+' : ''}${value} 半音`}
                </option>
              ))}
          </select>
        </label>
      </div>
      {(options.preset === 'solo-satb' || unavailableMethod) && (
        <fieldset className="arrange-engine" aria-label="编配方式">
          <legend>编配方式</legend>
          <label className={`arrange-engine-choice ${defaultMethodSelected ? 'selected' : ''}`}>
            <input
              type="radio"
              name="arrange-engine"
              checked={defaultMethodSelected}
              onChange={() => setOptions({ ...supportedOptions(), engine: 'v2' })}
            />
            <span>
              <strong>默认编配</strong>
              <small>按段落安排背景织体与低音。</small>
            </span>
          </label>
          <label
            className={`arrange-engine-choice ${!unavailableMethod && options.engine === 'source-chant' ? 'selected' : ''}`}
          >
            <input
              type="radio"
              name="arrange-engine"
              checked={!unavailableMethod && options.engine === 'source-chant'}
              disabled={options.preset !== 'solo-satb' || (!chantOptions.length && !usesChant)}
              onChange={() => {
                const selection = defaultChantSelection(project, options.leadPartId);
                setOptions({
                  ...supportedOptions(),
                  engine: 'source-chant',
                  accompanimentIds:
                    options.engine === 'source-chant' && selectedSources.length
                      ? selectedSources.map((option) => option.id)
                      : selection.accompanimentIds,
                  bassPartId:
                    options.engine === 'source-chant'
                      ? (bass?.id ?? selection.bassPartId)
                      : selection.bassPartId,
                });
              }}
            />
            <span>
              <strong>
                源谱吟唱 <em className="experimental-tag">实验</em>
              </strong>
              <small>
                {chantOptions.length
                  ? '从原谱伴奏提取和声，为背景生成长音吟唱。请逐段试听。'
                  : '原谱需要有伴奏声部。'}
              </small>
            </span>
          </label>
          {options.engine === 'source-chant' && (
            <div className="chant-sources">
              <p>和声来源（从原谱伴奏读取）</p>
              {chantOptions.length === 0 && (
                <p className="chant-empty">这份谱没有可用的伴奏声部，源谱吟唱无法使用。</p>
              )}
              {chantOptions.map((option) => (
                <label key={option.id} className="chant-source">
                  <input
                    type="checkbox"
                    checked={selectedSources.some((source) => source.id === option.id)}
                    onChange={(event) => {
                      const ids = selectedSources.map((source) => source.id);
                      const next = event.target.checked
                        ? [...ids, option.id]
                        : ids.filter((id) => id !== option.id);
                      const ordered = chantOptions.map((item) => item.id).filter((id) => next.includes(id));
                      setOptions({
                        ...options,
                        accompanimentIds: ordered,
                        bassPartId: ordered.includes(options.bassPartId ?? '')
                          ? options.bassPartId
                          : ordered.at(-1),
                      });
                    }}
                  />
                  {option.label}
                </label>
              ))}
              {selectedSources.length === 1 && <p>低音取自 {selectedSources[0].label}</p>}
              {selectedSources.length > 1 && (
                <label className="chant-bass">
                  低音取自
                  <select
                    value={bass?.id}
                    onChange={(event) => setOptions({ ...options, bassPartId: event.target.value })}
                  >
                    {selectedSources.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
        </fieldset>
      )}
      {options.preset !== 'solo-satb' && (
        <label className="toggle-row">
          <div>
            <MusicNotes size={22} />
            <div>
              <strong>加入人声打击乐</strong>
              <p>B / pf / ts 拟声音节，与主声部分开排练</p>
            </div>
          </div>
          <input
            type="checkbox"
            checked={options.percussion}
            onChange={(event) => setOptions({ ...options, percussion: event.target.checked })}
          />
          <span className="toggle-visual" />
        </label>
      )}
    </>
  );
  const content = (
    <>
      <p className="modal-description">
        {initialOptions
          ? '沿用上次的编配设置。重新编配后可撤销，恢复此前的编配与修改。'
          : '从原曲生成一份可编辑的合唱谱。两份谱会保存在同一个工程里。'}
      </p>
      <div className="preset-grid" role="radiogroup" aria-label="合唱编制">
        {presets.map((preset) => (
          <button
            key={preset.id}
            className={`preset ${preset.id === options.preset ? 'selected' : ''}`}
            role="radio"
            aria-checked={preset.id === options.preset}
            onClick={() =>
              setOptions({
                ...(preset.id === 'solo-satb' || preset.id === options.preset ? options : supportedOptions()),
                preset: preset.id,
              })
            }
          >
            <strong>{preset.label}</strong>
            <small>{preset.sub}</small>
            {preset.id === options.preset && <Check className="preset-check" size={18} weight="bold" />}
          </button>
        ))}
      </div>
      {lead && (
        <div className="workflow-summary">
          <strong>主旋律 · {lead.name}</strong>
          <span>
            {usesChant ? '源谱吟唱 · ' : ''}
            {options.transpose === 0
              ? '原调'
              : `移调 ${options.transpose > 0 ? '+' : ''}${options.transpose} 半音`}
          </span>
        </div>
      )}
      {!lead && (
        <p className="workflow-status" role="status">
          原曲需要至少一个有音高音符的声部，才能生成合唱谱。
        </p>
      )}
      {unavailableMethod && (
        <p className="workflow-status" role="status">
          当前编配使用「{unavailableMethod}」。要重新生成，请先选择工作台支持的编配方式。
        </p>
      )}
      <details
        className="workflow-details"
        open={unavailableMethod || (usesChant && !bass) ? true : undefined}
      >
        <summary>编配设置</summary>
        {settings}
      </details>
      <p className="subtle-note">生成后可以试听和校对。编配会尽量沿用已有歌词，其余使用拟声音节。</p>
      <div className="modal-actions">
        <button className="secondary-button" onClick={onClose}>
          返回
        </button>
        <button
          className="primary-button"
          disabled={!lead || Boolean(unavailableMethod) || (usesChant && !bass)}
          onClick={generate}
        >
          {initialOptions ? '重新生成编配' : '生成阿卡贝拉谱'} <ArrowRight size={18} />
        </button>
      </div>
    </>
  );
  return (
    <Modal title="阿卡贝拉编配" onClose={onClose} wide>
      <div className="workflow workflow-arrange">{content}</div>
    </Modal>
  );
}
