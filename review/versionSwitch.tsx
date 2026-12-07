import { createRoot } from 'react-dom/client';
import { VersionSwitch, type VersionOption } from '../src/components/rehearsal/VersionSwitch';

/** Share the workbench control without making a static listening page own any React audio state. */
export function mountVersionSwitch(host: HTMLElement) {
  const root = createRoot(host);
  return {
    update(versions: VersionOption[], value: string, onChange: (value: string) => void) {
      root.render(<VersionSwitch versions={versions} value={value} onChange={onChange} />);
    },
    dispose: () => root.unmount(),
  };
}
