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

export function ChoirRanges({ profile, disabled, onChange }: Props) {
  return (
    <details className="choir-ranges">
      <summary>歌手音域</summary>
      {voices.map((v) => {
        const range = profile.ranges?.[v];
        const set = (value?: [number, number]) => {
          const ranges = { ...profile.ranges };
          if (value) ranges[v] = value;
          else delete ranges[v];
          onChange({ ...profile, ranges: Object.keys(ranges).length ? ranges : undefined });
        };
        return (
          <div key={v}>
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
          </div>
        );
      })}
    </details>
  );
}
