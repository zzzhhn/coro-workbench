import { Fragment, useRef, useState } from 'react';
import { RangeAudition } from './rehearsal/flow/RangeAudition';
import { sectionsSATB } from '../lib/arrangementEngines';
import { pitchName } from '../lib/music';
import type { EnsembleProfile } from '../lib/types';

const voices = ['Solo', ...sectionsSATB] as const;
const labels = { Solo: '主唱', S: '女高', A: '女低', T: '男高', B: '男低', VP: '人声打击乐' };
const typical = { Solo: [48, 79], S: [60, 77], A: [55, 69], T: [50, 65], B: [40, 55] } as const;
type Props = { profile: EnsembleProfile; disabled: boolean; onChange: (value: EnsembleProfile) => void };

export function ChoirSetup({ profile, disabled, onChange }: Props) {
  const total = voices.reduce((n, v) => n + profile[v], profile.VP as number);
  return (
    <fieldset className="choir-setup" disabled={disabled}>
      <legend>
        谁来唱 <span>共 {total} 人</span>
      </legend>
      <div className="choir-counts">
        {[...voices, 'VP' as const].map((v) => (
          <label key={v}>
            <span>
              {v} <small>{labels[v]}</small>
            </span>
            <input
              aria-label={labels[v] + '人数'}
              type="number"
              min={v === 'VP' ? 0 : 1}
              max={v === 'VP' || v === 'Solo' ? 1 : 99}
              step={1}
              readOnly={v === 'Solo'}
              value={profile[v]}
              onChange={(e) => {
                const value = e.target.valueAsNumber;
                if (Number.isInteger(value) && e.target.validity.valid) onChange({ ...profile, [v]: value });
              }}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ChoirRanges({ profile, disabled, onChange, onListen }: Props & { onListen: (pitch: number) => Promise<void> }) {
  const [trying, setTrying] = useState<typeof voices[number]>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => { setTrying(undefined); opener.current?.focus({ preventScroll: true }); };
  return (
    <details className="choir-ranges" onToggle={e => { if (!e.currentTarget.open) setTrying(undefined); }}>
      <summary>歌手音域</summary>
      {voices.map((v) => {
        const range = profile.ranges?.[v];
        const set = (value?: [number, number]) => {
          setTrying(undefined);
          const ranges = { ...profile.ranges };
          if (value) ranges[v] = value;
          else delete ranges[v];
          onChange({ ...profile, ranges: Object.keys(ranges).length ? ranges : undefined });
        };
        return (
          <Fragment key={v}><div>
            <label>
              <input
                type="checkbox"
                disabled={disabled}
                checked={!!range}
                onChange={(e) => set(e.target.checked ? [...typical[v]] : undefined)}
              />{' '}
              {labels[v]}
            </label>
            {range ? (
              [0, 1].map((i) => (
                <select
                  key={i}
                  disabled={disabled}
                  aria-label={labels[v] + (i ? '最高音' : '最低音')}
                  value={range[i]}
                  onChange={(e) =>
                    set(i ? [range[0], Number(e.target.value)] : [Number(e.target.value), range[1]])
                  }
                >
                  {Array.from({ length: 128 }, (_, j) => j)
                    .filter((m) => (i ? m > range[0] : m < range[1]))
                    .map((m) => (
                      <option key={m} value={m}>
                        {pitchName(m)}
                      </option>
                    ))}
                </select>
              ))
            ) : (
              <small>{v === 'Solo' ? '保持原谱' : '常规音域'}</small>
            )}
            {range && !disabled && <button type="button" className="text-button range-try" aria-expanded={trying === v}
              aria-label={`试唱${labels[v]}最高音`} onClick={e => { opener.current = e.currentTarget; setTrying(trying === v ? undefined : v); }}>试唱上限</button>}
          </div>
          {range && !disabled && trying === v && <RangeAudition key={`${v}:${range.join(':')}`} voice={labels[v]} low={range[0]} high={range[1]}
            onListen={onListen} onClose={close} onApply={n => { set([range[0], n]); close(); }} />}
          </Fragment>
        );
      })}
    </details>
  );
}
