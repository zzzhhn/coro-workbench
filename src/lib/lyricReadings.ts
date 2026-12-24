import type { NoteEvent, ScorePart } from './types';

// Singing aids, not replacement lyrics. Work in the original stream of
// syllables before the engraver cuts a part into systems or tie fragments.
const hangul = /[가-힣]/;
const kana = /[ぁ-ゖァ-ヶー]/;
export const canReadLyrics = (parts: ScorePart[]) => parts.some(p => p.notes.some(n =>
  n.lyric && (n.lyricReading || hangul.test(n.lyric) || kana.test(n.lyric))));

const initials = 'g kk n d tt r m b pp s ss _ j jj ch k t p h'.split(' ');
const vowels = 'a ae ya yae eo e yeo ye o wa wae oe yo u wo we wi yu eu ui i'.split(' ');
const endings = '_ k k k n n n t l k m l l l p l m p p t t ng t t k t p t'.split(' ');
// Leftover coda / next attack before a vowel, indexed by jongseong.
const liaison = ['','/g','/kk','k/s','/n','n/j','/n','/d','/r','l/g','l/m','l/b',
  'l/s','l/t','l/p','/r','/m','/b','p/ss','/s','/ss','','/j','/ch','/k','/t','/p','/'];
function syllable(char: string) {
  const index = char.charCodeAt(0) - 0xac00, ending = index % 28;
  return { head: initials[Math.floor(index / 588)].replace('_', ''), vowel: vowels[Math.floor(index / 28) % 21],
    ending, tail: endings[ending].replace('_', '') };
}
type Hangul = ReturnType<typeof syllable>;
const aspirate: Record<string, string> = { g:'k', d:'t', b:'p', j:'ch', s:'ss' };
function connect(a: Hangul, b: Hangul) {
  if (!a.ending) return;
  if (!b.head) {
    const pair = liaison[a.ending];
    if (!pair) return;
    [a.tail, b.head] = pair.split('/');
    if (b.vowel === 'i' && (b.head === 'd' || b.head === 't')) b.head = b.head === 'd' ? 'j' : 'ch';
    if (a.tail === 'l' && b.head === 's') b.head = 'ss';
    return;
  }
  if ([6,15,27].includes(a.ending) && aspirate[b.head]) {
    a.tail = a.ending === 27 ? '' : a.tail;
    b.head = aspirate[b.head];
    return;
  }
  if (b.head === 'h' && ['k','p','t'].includes(a.tail)) {
    b.head = [22,23].includes(a.ending) || (a.tail === 't' && b.vowel === 'i') ? 'ch' : a.tail;
    a.tail = '';
  } else if ((a.tail === 'n' && b.head === 'r') || (a.tail === 'l' && ['n','r'].includes(b.head))) {
    a.tail = b.head = 'l';
  } else {
    if (b.head === 'r' && a.tail) b.head = 'n';
    if (b.head === 'n' || b.head === 'm') {
      a.tail = ({ k:'ng', t:'n', p:'m' } as Record<string,string>)[a.tail] ?? a.tail;
    } else if (['k','t','p'].includes(a.tail) && ['g','d','b','s','j'].includes(b.head)) {
      b.head = ({ g:'kk', d:'tt', b:'pp', s:'ss', j:'jj' } as Record<string,string>)[b.head];
    }
  }
}

const mora: Record<string, string> = {};
for (const row of [
  'あいうえお a i u e o', 'かきくけこ ka ki ku ke ko', 'さしすせそ sa shi su se so',
  'たちつてと ta chi tsu te to', 'なにぬねの na ni nu ne no', 'はひふへほ ha hi fu he ho',
  'まみむめも ma mi mu me mo', 'やゆよ ya yu yo', 'らりるれろ ra ri ru re ro',
  'わゐゑをん wa i e o n', 'がぎぐげご ga gi gu ge go', 'ざじずぜぞ za ji zu ze zo',
  'だぢづでど da ji zu de do', 'ばびぶべぼ ba bi bu be bo', 'ぱぴぷぺぽ pa pi pu pe po',
  'ぁぃぅぇぉゃゅょゎゔゕゖ a i u e o ya yu yo wa vu ka ke',
]) {
  const [letters, ...sounds] = row.split(' ');
  [...letters].forEach((letter, i) => mora[letter] = sounds[i]);
}
const blends: Record<string,string> = {
  てぃ:'ti', でぃ:'di', とぅ:'tu', どぅ:'du', ふぁ:'fa', ふぃ:'fi', ふぇ:'fe', ふぉ:'fo',
  うぃ:'wi', うぇ:'we', うぉ:'wo', しぇ:'she', ちぇ:'che', じぇ:'je', つぁ:'tsa', つぃ:'tsi',
  つぇ:'tse', つぉ:'tso', ゔぁ:'va', ゔぃ:'vi', ゔぇ:'ve', ゔぉ:'vo', いぇ:'ye',
};
for (const c of 'きぎしじちぢにひびぴみり') {
  const base = mora[c].replace(/i$/, '');
  for (const y of 'ゃゅょ') blends[c + y] = base + (['sh','j','ch'].includes(base) ? mora[y].slice(1) : mora[y]);
}
const hira = (c: string) => /[ァ-ヶ]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 96) : c;
function kanaSounds(text: string) {
  const chars = [...text].map(hira);
  const sounds = chars.map(c => mora[c] ?? '');
  for (let i = 0; i < chars.length; i++) {
    const pair = blends[chars[i] + chars[i + 1]];
    if (pair) {
      sounds[i] = pair.slice(0, -1);
      sounds[++i] = pair.slice(-1);
    } else if (chars[i] === 'っ') {
      const next = sounds[i + 1] ?? '';
      sounds[i] = next.startsWith('ch') ? 't' : next.match(/^[^aeioun]/)?.[0] ?? '';
    } else if (chars[i] === 'ー') {
      sounds[i] = sounds[i - 1]?.match(/[aeiou]$/)?.[0] ?? '';
    } else if (chars[i] === 'ん' && /^[aeiouy]/.test(sounds[i + 1] ?? '')) sounds[i] = "n'";
  }
  return sounds;
}

export function lyricReadings(notes: readonly NoteEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  const streams = new Map<string, NoteEvent[]>();
  for (const n of notes) {
    if (n.midi === null) continue;
    const key = (n.staff ?? 1) + ':' + (n.voice ?? '1');
    const stream = streams.get(key) ?? [];
    stream.push(n);
    streams.set(key, stream);
  }
  for (const stream of streams.values()) {
    let previous: NoteEvent | undefined;
    let chars: string[] = [], owners: string[] = [];
    const flush = () => {
      if (!chars.length) return;
      let sounds: string[];
      if (hangul.test(chars[0])) {
        const syllables = chars.map(syllable);
        for (let i = 1; i < syllables.length; i++) connect(syllables[i - 1], syllables[i]);
        sounds = syllables.map(s => s.head + s.vowel + s.tail);
      } else sounds = kanaSounds(chars.join(''));
      sounds.forEach((sound, i) => {
        const id = owners[i];
        if (sound) out.set(id, (out.get(id) ?? '') + sound);
      });
      chars = []; owners = [];
    };
    for (const n of stream.sort((a,b) => a.start - b.start)) {
      if (previous && (n.start - previous.start - previous.duration > .26 || n.start <= previous.start)) flush();
      previous = n;
      if (!n.lyric) continue; // melisma
      const text = n.lyric.normalize('NFKC');
      if (!hangul.test(text) && !kana.test(text)) { flush(); continue; }
      for (const c of text) {
        if (c === '-' || c === '_') continue;
        if (!hangul.test(c) && !kana.test(c)) { flush(); continue; }
        if (chars.length && hangul.test(c) !== hangul.test(chars[0])) flush();
        chars.push(c); owners.push(n.id);
      }
    }
    flush();
  }
  for (const n of notes) {
    const custom = n.lyricReading?.trim();
    if (n.lyric && custom) out.set(n.id, custom);
    // Never pass off the kana suffix of an unknown kanji word as the full reading.
    else if (n.lyric && /\p{Script=Han}/u.test(n.lyric)) out.delete(n.id);
  }
  return out;
}
