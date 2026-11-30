export const AUDITION_PATH = '/output/auditions/';
export const AUDITION_MAX_BYTES = 300 * 1024 * 1024;

export function auditionFilename(path: string): string | undefined {
  if (!path.startsWith(AUDITION_PATH)) return undefined;
  const name = path.slice(AUDITION_PATH.length);
  if (!name || name.startsWith('.') || name.length > 180 || !/\.coro$/i.test(name)) return undefined;
  if (/[\\/%?#:\u0000-\u001f\u007f]/u.test(name)) return undefined;
  return name;
}
