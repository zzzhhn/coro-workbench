import type { NoteEvent, PartRole } from './types';

// Five sustained vowels, not speech synthesis. Keys and loop points describe
// public/soundfonts/pop_voice.json. See its README for attribution and edits.
const roots = {
  lead: [55, 60, 65, 70, 76],
  section: [48, 54, 60, 65, 71, 77],
  bass: [42, 48, 54],
};
export const POP_LOOP = { start: .27, end: .97 };
const heldVowel = Symbol('heldVowel');
const continues = Symbol('continues');
type Sung = NoteEvent & { [heldVowel]?: boolean; [continues]?: boolean };

export function popVowel(lyric = ''): string {
  const text = lyric.normalize('NFC').trim().toLowerCase().replace(/[.,!?\-]+$/, '');
  if (lyric.trim() === 'A') return 'e';
  if (/^[bcdegptvz]$/.test(text)) return 'i';
  if (/^[flmnsx]$/.test(text)) return 'e';
  const syllable = text.match(/[가-힣]/)?.[0];
  if (syllable) {
    // Map the 21 Hangul medial vowels to the nearest available colour.
    return 'aeaeoeoeoaeeoooeiouii'[Math.floor((syllable.charCodeAt(0) - 0xac00) / 28) % 21];
  }
  if (/^(h?m+|d[mn]|dum|bum)$/.test(text)) return 'u';
  if (/^(at|an|and|ba|ra|la|ha|ya|na)$/.test(text)) return 'a';
  if (/^(me|we|see|be|she|he|ti|di|ii|tee)$|ee|ing$/.test(text)) return 'i';
  if (/oo|ou|^([hdw]?[ou]|oh|on|to|two|for|so|no|know|got|want|what|drop)$|tion$/.test(text)) return 'o';
  if (/ay|eh|ey|e/.test(text)) return 'e';
  return 'a';
}

/** The cache distinguishes instrument, vowel and recording pitch. Adjacent
 * sung notes can use the same sample at different playback rates. */
export function popSample(role: PartRole, midi: number, lyric?: string): [string, number] {
  const section = role === 'bass' ? 'bass' : role === 'harmony' ? 'section' : 'lead';
  const vowel = popVowel(lyric);
  const color = section === 'bass' && vowel !== 'u' ? 'o' : vowel;
  const root = roots[section].reduce((a, b) => Math.abs(a - midi) <= Math.abs(b - midi) ? a : b);
  return ['pop_voice:' + section + '-' + color, root];
}

/** A word can extend over several notes. Carry the vowel only within a
 * connected, monophonic line. Never write synthetic lyrics into the score. */
export function carryVowels(notes: NoteEvent[]): NoteEvent[] {
  const previous = new Map<string, number>();
  const result: Sung[] = notes.slice();
  const line = (note: NoteEvent) => (note.staff ?? 1) + '/' + (note.voice ?? 1);
  const stack = new Set<number>();
  notes.forEach((note, i) => {
    const key = line(note);
    const j = previous.get(key);
    if (j !== undefined && notes[j].start + notes[j].duration > note.start + .0001) {
      stack.add(j);
      stack.add(i);
    }
    previous.set(key, i);
  });
  previous.clear();
  notes.forEach((note, i) => {
    const key = line(note);
    const j = previous.get(key);
    if (note.midi === null || note.vocalDelivery || stack.has(i)) {
      previous.delete(key);
      return;
    }
    if (!note.lyric && j !== undefined) {
      const last = result[j];
      if (last.lyric && Math.abs(last.start + last.duration - note.start) < .0001) {
        result[j] = { ...last, [continues]: true };
        result[i] = { ...note, lyric: last.lyric, [heldVowel]: true };
      }
    }
    previous.set(key, i);
  });
  return result;
}

/** Slow opening for a hum or glide, darkening on a final nasal. Treat a
 * melisma as one syllable even when the playback window cuts through it. */
export function vowelShape(note: Sung) {
  const word = note.lyric?.normalize('NFC').trim().toLowerCase() ?? '';
  const initial = word.charCodeAt(0) - 0xac00;
  const final = word.charCodeAt(word.length - 1) - 0xac00;
  const open = initial >= 0 && initial < 11172
    ? [2, 5, 6].includes(Math.floor(initial / 588)) : /^[mnwly]/.test(word) && word.length > 1;
  const close = final >= 0 && final < 11172
    ? [4, 16, 21].includes(final % 28) : /(m|n|ng)$/.test(word);
  return { open: !note[heldVowel] && open, close: !note[continues] && close };
}

/** Timing cues for sibilants, breath and stops. No new noise on a melisma. */
export function mouthAttack(note: NoteEvent, role?: PartRole) {
  if (!note.lyric || heldVowel in note || note.vocalDelivery) return;
  const word = note.lyric.trim().normalize('NFC').toLowerCase();
  const initial = word.charCodeAt(0);
  const key = initial >= 0xac00 && initial <= 0xd7a3
    ? 'kknddrmbbss-jjcktph'[Math.floor((initial - 0xac00) / 588)] : word[0];
  // The band's rhythm syllables deliberately have a sharp attack. On a
  // sung word that same noise can peak above the vowel like a hi-hat.
  const air = role === 'lead' ? .15 : 1;
  if (key === 's' || key === 'f' || key === 'z' || key === 'j' || key === 'c')
    return { frequency: 6100, length: .069, level: air * .32 };
  if (key === 'h') return { frequency: 2650, length: .068, level: air * .14 };
  if (key && 'bptdk'.includes(key)) return { frequency: key === 't' ? 5250 : 2450, length: .035, level: air * (key === 't' ? .39 : .29) };
}

export function popEnvelope(duration: number, gate: number, note?: Sung) {
  const connected = note?.[continues];
  const hold = connected && gate === .94 ? duration : duration * gate;
  const attack = note && mouthAttack(note) ? .025 : .012;
  return { attack: Math.min(attack, hold * .24), hold, release: Math.min(connected ? .038 : .032, hold * .14) };
}
