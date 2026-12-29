import { FieldSelect } from './rehearsal/GlideSelect';
import { SpeakerHigh } from '@phosphor-icons/react';
import { Fragment, useRef, useState } from 'react';
import { RangeAudition } from './rehearsal/flow/RangeAudition';
import { choirSize } from '../lib/recordingChoir';
import { pitchName } from '../lib/music';
import type { EnsembleProfile } from '../lib/types';

const voices = ['Solo', 'S', 'A', 'T', 'Bar', 'B'] as const;
const labels = { Solo: '主唱', S: '女高', A: '女低', T: '男高', Bar: '男中', B: '男低', VP: '人声打击乐' };
const typical = { Solo: [48, 79], S: [60, 77], A: [55, 69], T: [50, 65], Bar: [43, 60], B: [40, 55] } as const;
type Props = { profile: EnsembleProfile; disabled: boolean; onChange: (value: EnsembleProfile) => void };

export function ChoirSetup({ profile, disabled, onChange }: Props) {
  const total = choirSize(profile);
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
              min={v === 'VP' || v === 'Bar' ? 0 : 1}
              max={v === 'VP' || v === 'Bar' ? 1 : v === 'Solo' ? 2 : 99}
              step={1}
              value={profile[v] ?? 0}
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
  const [trying, setTrying] = useState<{ voice: typeof voices[number]; end: 0 | 1 }>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => { setTrying(undefined); opener.current?.focus({ preventScroll: true }); };
  return (
    <details className="choir-ranges" onToggle={e => { if (!e.currentTarget.open) setTrying(undefined); }}>
      <summary>歌手音域</summary>
      {disabled && <p className="range-locked">已有锁定段落，可试唱，解锁后可修改音域。</p>}
      <div className="range-head" aria-hidden="true"><span>自定义</span><span>最低音</span><span>最高音</span></div>
      {voices.filter(v => v !== 'Bar' || profile.Bar).map((v) => {
        const range = profile.ranges?.[v];
        const bounds = range ?? typical[v];
        const candidate = trying?.voice === v ? trying.end : undefined;
        const changeEnd = (end: 0 | 1, pitch: number) => {
          if (!disabled) set(end ? [bounds[0], pitch] : [pitch, bounds[1]]);
        };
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
            {([0, 1] as const).map(i => {
              const name = labels[v] + (i ? '最高音' : '最低音');
              return <span className="range-end" key={i}>
                {range && !disabled ? (
                  <FieldSelect aria-label={name} value={bounds[i]} onChange={e => changeEnd(i, Number(e.target.value))}>
                    {Array.from({ length: i ? 127 - bounds[0] : bounds[1] }, (_, j) => j + (i ? bounds[0] + 1 : 0))
                      .map(m => <option key={m} value={m}>{pitchName(m)}</option>)}
                  </FieldSelect>
                ) : <small>{!range && v === 'Solo' ? '原谱' : pitchName(bounds[i])}</small>}
                <button type="button" className="range-try" aria-expanded={candidate === i}
                  aria-label={`试唱${name}`} title={`试唱${name}`}
                  onClick={e => {
                    opener.current = e.currentTarget;
                    setTrying(candidate === i ? undefined : { voice: v, end: i });
                  }}><SpeakerHigh size={16}/></button>
              </span>;
            })}
          </div>
          {candidate !== undefined && <RangeAudition key={`${v}:${candidate}:${bounds.join(':')}`}
            voice={labels[v]} low={bounds[0]} high={bounds[1]} end={candidate} referenceOnly={!range && v === 'Solo'}
            onListen={onListen} onClose={close}
            onApply={disabled ? undefined : n => { changeEnd(candidate, n); close(); }} />}
          </Fragment>
        );
      })}
    </details>
  );
}
