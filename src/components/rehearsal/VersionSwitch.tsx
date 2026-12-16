import RubberSegment from './RubberSegment';

export type VersionOption = { value: string; label: string };

export function VersionSwitch({ versions, value, onChange }: {
  versions: VersionOption[]; value: string; onChange: (value: string) => void;
}) {
  return <RubberSegment className="version-switch" items={versions} value={value} onChange={onChange}
    aria-label="试听版本" size="sm" radius={6} equalSlots={false} stretch={50} glide={0}
    trackColor="var(--soft, #eeeae0)" textColor="var(--ink, #27231f)" thumbColor="var(--action, #433c32)"
    activeTextColor="#fff8ec" />;
}
