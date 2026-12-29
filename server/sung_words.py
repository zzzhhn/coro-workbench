"""Conservative text annotation of existing singing attacks from same-clock ASR.

Accepts MLX Whisper word timing, not segment text. Scores are screening
heuristics. Multiple channels of the same recognizer are correlated evidence.
"""

from bisect import bisect_left
from collections import Counter, defaultdict
from dataclasses import dataclass
from math import isfinite
from statistics import median
import unicodedata

from .lead_event_anchors import vowel_links


@dataclass(frozen=True)
class Word:
    channel: str
    line: int
    units: tuple[str, ...]
    start: float
    end: float
    probability: float
    clean: bool
    clocks: tuple[tuple[float, float], ...] = ()

    @property
    def key(self):
        return tuple(unit.casefold() for unit in self.units)


@dataclass(frozen=True)
class Attack:
    id: str
    start: float
    end: float
    score_start: float
    writable: bool


@dataclass(frozen=True)
class Match:
    indices: tuple[int, ...]
    words: tuple[Word, ...]
    rows: tuple[dict, ...]
    fit: float

    @property
    def weight(self):
        support = (0.0, 0.8, 1.55, 2.0)[min(3, len(self.words))]
        return len(self.rows) * (support + 0.5 * self.fit)


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def _interval(start, end):
    return _number(start) and _number(end) and 0 <= start < end


def _ideographic(c):
    if len(c) != 1:
        return False
    name = unicodedata.name(c, '')
    return name.startswith(('CJK UNIFIED IDEOGRAPH-', 'HANGUL SYLLABLE '))


def _units(value):
    if not isinstance(value, str):
        return ()
    value = unicodedata.normalize('NFKC', value).strip().replace('’', "'").replace('‐', '-')
    if len(value) > 36 or not value or value.startswith(('[', '(', '<', '{')):
        return ()
    while value and unicodedata.category(value[0]).startswith('P'):
        value = value[1:]
    while value and unicodedata.category(value[-1]).startswith('P'):
        value = value[:-1]
    compact = ''.join(value.split())
    if 1 <= len(compact) <= 6 and all(_ideographic(c) for c in compact):
        return tuple(compact)
    if not any(_ideographic(c) for c in value) and any(c.isalpha() for c in value):
        if all(c.isalpha() or c in "'-" for c in value):
            return (value,)
    return ()


def _words(streams):
    lines = []
    group_keys = set()
    for channel, stream in sorted(streams.items()):
        for line, segment in enumerate(stream.get('segments') or []):
            start, end = segment.get('start'), segment.get('end')
            if not _interval(start, end):
                continue
            logp = segment.get('avg_logprob', -0.5)
            silence = segment.get('no_speech_prob', 0.2)
            repeat = segment.get('compression_ratio', 1.5)
            if not all(map(_number, (logp, silence, repeat))) or logp < -1.0 or silence > 0.6 or repeat > 2.6:
                continue
            clean = all(k in segment for k in ('avg_logprob', 'no_speech_prob', 'compression_ratio'))
            clean = clean and logp >= -0.40 and silence <= 0.20 and repeat <= 2.0
            words = []
            for word in segment.get('words') or []:
                a, b, probability = word.get('start'), word.get('end'), word.get('probability')
                units = _units(word.get('word'))
                if (
                    not units
                    or not _interval(a, b)
                    or a < start - 0.25
                    or b > end + 0.25
                    or b - a > 6
                    or not _number(probability)
                    or not 0.35 <= probability <= 1
                ):
                    words.append(None)
                    continue
                w = Word(channel, line, units, a, b, probability, clean, ((a, b),) if len(units) == 1 else ())
                words.append(w)
                if len(units) > 1:
                    group_keys.add(w.key)
            lines.append(words)
    result = []
    for line in lines:
        result.extend(w for w in line if w)
        for i, first in enumerate(line):
            if not first or len(first.units) != 1 or not _ideographic(first.units[0]):
                continue
            pieces = [first]
            for following in line[i + 1 : i + 6]:
                if (
                    not following
                    or len(following.units) != 1
                    or not _ideographic(following.units[0])
                    or following.start <= pieces[-1].start
                    or following.end <= pieces[-1].end
                    or not -0.10 <= following.start - pieces[-1].end <= 0.23
                ):
                    break
                pieces.append(following)
                units = tuple(w.units[0] for w in pieces)
                if units in group_keys:
                    result.append(
                        Word(
                            first.channel,
                            first.line,
                            units,
                            first.start,
                            following.end,
                            min(w.probability for w in pieces),
                            all(w.clean for w in pieces),
                            tuple(w.clocks[0] for w in pieces),
                        )
                    )
    return result


def _same_word(a, b):
    width = min(a.end - a.start, b.end - b.start)
    overlap = min(a.end, b.end) - max(a.start, b.start)
    return overlap >= min(0.055, width * 0.3) and abs(a.start - b.start) <= min(0.50, 0.18 + width * 0.45)


def _clusters(words):
    groups = defaultdict(list)
    for word in sorted(words, key=lambda w: (w.start, -len(w.clocks), -w.probability)):
        peers = groups[word.key]
        possible = [
            c
            for c in peers
            if all(_same_word(word, p) for p in c) and all(word.channel != p.channel for p in c)
        ]
        if possible:
            closest = min(possible, key=lambda c: abs(word.start - median(w.start for w in c)))
            closest.append(word)
        else:
            peers.append([word])
    return [tuple(c) for peers in groups.values() for c in peers]


def _attacks(notes, timing):
    count = Counter(n.get('id') for n in notes if isinstance(n.get('id'), str))
    clock = {}
    for row in timing:
        note_id = row.get('noteId')
        if isinstance(note_id, str):
            clock[note_id] = None if note_id in clock else row
    links = vowel_links(notes, timing)
    tied = {n['tieTo'] for n in notes if isinstance(n.get('tieTo'), str)}
    result = []
    for note in notes:
        note_id = note.get('id')
        row = clock.get(note_id) if isinstance(note_id, str) else None
        if not row or not _interval(row.get('sourceStartSeconds'), row.get('sourceEndSeconds')):
            continue
        if not _interval(row.get('scoreStartSeconds'), row.get('scoreEndSeconds')):
            continue
        if row.get('fallback') is True or count[note_id] != 1:
            continue
        writable = (
            type(note.get('midi')) is int
            and 0 <= note['midi'] <= 127
            and note.get('vocalDelivery') != 'spoken'
            and not note.get('lyric')
            and note_id not in tied
        )
        if note_id in links:
            # A word beginning on the glide belongs to the vowel's attack.
            if result and result[-1].id == links[note_id] and count[links[note_id]] == 1:
                a = result[-1]
                result[-1] = Attack(a.id, a.start, row['sourceEndSeconds'], a.score_start, a.writable and writable)
            continue
        result.append(
            Attack(
                note_id,
                row['sourceStartSeconds'],
                row['sourceEndSeconds'],
                row['scoreStartSeconds'],
                writable,
            )
        )
    return sorted(result, key=lambda a: (a.start, a.score_start, a.id))


def _fits(attacks, onsets, left, right):
    # Word aligners include leading silence, especially after an instrumental
    # gap. Look for the vowel inside that word rather than snapping the next
    # word to the first onset. Never reach across a new intervening syllable.
    lo = bisect_left(onsets, left - 0.15)
    for i in range(lo, bisect_left(onsets, right - 0.025)):
        a = attacks[i]
        overlap = min(right, a.end) - max(left, a.start)
        shortest = min(right - left, a.end - a.start)
        if overlap < min(0.05, 0.30 * shortest):
            continue
        if a.start - left > 0.6 and (i != lo or right - a.start > 1.3):
            continue
        # The source vowel usually trails the beginning of the ASR span.
        # A long melisma still takes its word on the first attack.
        attack = max(0.0, 1 - abs(a.start - left - min(0.10, (right - left) * 0.24)) / 0.52)
        rate = overlap / shortest
        yield i, 0.62 * attack + 0.38 * rate


def _single_slots(attacks, onsets, start, end):
    options = sorted(_fits(attacks, onsets, start, end), key=lambda row: -row[1])
    if not options or not attacks[options[0][0]].writable:
        return []
    blocked = [fit for i, fit in options if not attacks[i].writable]
    return [
        ((i,), fit, ((start, end),), 'asr-word')
        for i, fit in options
        if attacks[i].writable and (not blocked or fit >= max(blocked) + 0.16)
    ]


def _group_slots(words, attacks, onsets, start, end):
    splits = [w.clocks for w in words if w.clocks]
    if splits:
        clocks = tuple(
            (median(v[i][0] for v in splits), median(v[i][1] for v in splits))
            for i in range(len(words[0].units))
        )
        slots = [_single_slots(attacks, onsets, a, b) for a, b in clocks]
        if not all(slots):
            return []
        best = [slot[0] for slot in slots]
        ids = tuple(p[0][0] for p in best)
        if any(len(slot) > 1 and slot[0][1] - slot[1][1] < 0.12 for slot in slots) or any(
            b != a + 1 for a, b in zip(ids, ids[1:])
        ):
            return []
        return [(ids, min(p[1] for p in best), clocks, 'asr-split-word')]
    lo = bisect_left(onsets, start - 0.10)
    hi = bisect_left(onsets, end - 0.035)
    ids = tuple(range(lo, hi))
    if (
        len(ids) != len(words[0].units)
        or not all(attacks[i].writable for i in ids)
        or attacks[lo].start - start > 0.60
        and (lo and attacks[lo - 1].end > start - 0.15)
    ):
        return []
    clocks = tuple((max(start, attacks[i].start), min(end, attacks[i].end)) for i in ids)
    if any(not _interval(a, b) or b - a < 0.055 for a, b in clocks):
        return []
    return [(ids, 0.65, clocks, 'note-within-asr-word')]


def _match(words, attacks, onsets):
    start = median(w.start for w in words)
    end = median(w.end for w in words)
    label = max(words, key=lambda w: (w.probability, -w.line)).units
    if len(label) == 1:
        slots = _single_slots(attacks, onsets, start, end)
    elif len(words) >= 2:
        slots = _group_slots(words, attacks, onsets, start, end)
    else:
        return
    for indices, fit, clocks, basis in slots:
        score_times = [attacks[i].score_start for i in indices]
        if any(b <= a for a, b in zip(score_times, score_times[1:])):
            continue
        rows = tuple(
            dict(
                noteId=attacks[i].id,
                text=text,
                start=a,
                end=b,
                support=len(words),
                channels=sorted(w.channel for w in words),
                basis=basis,
                probability=round(median(w.probability for w in words), 4),
                onset=attacks[i].start,
            )
            for i, text, (a, b) in zip(indices, label, clocks)
        )
        if all(b['start'] > a['start'] and b['end'] > a['end'] for a, b in zip(rows, rows[1:])):
            yield Match(indices, words, rows, fit)


def _compatible(a, b, attacks):
    x, y = a.rows[-1], b.rows[0]
    return (
        a.indices[-1] < b.indices[0]
        and attacks[a.indices[-1]].score_start < attacks[b.indices[0]].score_start
        and x['start'] < y['start']
        and x['end'] < y['end']
        and x['end'] - y['start'] <= 0.12
    )


def _best_path(matches, attacks):
    path = sorted(matches, key=lambda m: (m.indices[-1], m.rows[-1]['end']))
    if not path:
        return []
    scores, prev, prefix = [], [], []
    for i, match in enumerate(path):
        # The best prefix gives an upper bound even when attacks have
        # competing labels. Most passages only need the last few candidates.
        last = None
        best = 0.0
        for j in range(i - 1, -1, -1):
            if prefix[j] <= best:
                break
            if scores[j] > best and _compatible(path[j], match, attacks):
                last, best = j, scores[j]
        scores.append(match.weight + best)
        prev.append(last)
        prefix.append(max(prefix[-1] if prefix else 0.0, scores[-1]))
    i = max(range(len(scores)), key=scores.__getitem__)
    chosen = []
    while i is not None:
        chosen.append(path[i])
        i = prev[i]
    return list(reversed(chosen))


def _filter_competition(matches):
    by_note = defaultdict(list)
    for m in matches:
        for i, row in zip(m.indices, m.rows):
            by_note[i].append((row, m))
    for m in matches:
        if not any(
            _ambiguous(row, m, b, other) for i, row in zip(m.indices, m.rows) for b, other in by_note[i]
        ):
            yield m


def _ambiguous(row, m, b, other):
    if b['text'].casefold() == row['text'].casefold():
        return False
    shared = min(row['end'], b['end']) - max(row['start'], b['start'])
    if shared <= 0.40 * min(row['end'] - row['start'], b['end'] - b['start']):
        return False
    return len(other.words) > len(m.words) or (len(other.words) == len(m.words) and other.fit + 0.20 >= m.fit)


def _strong_single(match, trusted, attacks):
    word = match.words[0]
    onset = attacks[match.indices[0]].start
    if not (
        word.clean
        and word.probability >= 0.97
        and abs(onset - word.start) <= 0.115
        and 0.11 <= word.end - word.start <= 1.25
    ):
        return False
    near = [
        m
        for m in trusted
        if any(w.channel == word.channel and w.line == word.line for w in m.words)
        and abs(m.rows[0]['start'] - word.start) < 2.8
    ]
    return any(_compatible(m, match, attacks) for m in near) and any(
        _compatible(match, m, attacks) for m in near
    )


def _middle_word(stream, left, right):
    """Find one token between the actual two anchors, even across a segment cut."""
    if not left.clean or not right.clean or not 0 <= right.line - left.line <= 1:
        return None
    words = [w for s in stream['segments'][left.line : right.line + 1] for w in s['words']]
    at = [i for i, w in enumerate(words) if (w.get('start'), w.get('end')) == (left.start, left.end)]
    if len(at) != 1 or at[0] + 2 >= len(words):
        return None
    w, last = words[at[0] + 1 : at[0] + 3]
    if (last.get('start'), last.get('end')) != (right.start, right.end):
        return None
    a, b, p = w.get('start'), w.get('end'), w.get('probability')
    units = _units(w.get('word'))
    # One collapsed clock can vote on spelling. It cannot provide timing.
    if (
        len(units) == 1
        and all(map(_number, (a, b, p)))
        and 0.2 <= p <= 1
        and max(0, left.end - 0.08) <= a <= b <= right.start + 0.08
        and b - a <= 1.5
    ):
        return Word(left.channel, left.line, units, a, b, p, True)
    return None


def _bracketed(prev, nxt, slot, streams, phrases):
    # Both anchors must already be placed by the normal pass.
    if not all(len(m.words) == 3 and len(m.rows) == 1 for m in (prev, nxt)):
        return None
    left, right = prev.rows[0], nxt.rows[0]
    if right['start'] - left['end'] > 1.5 or min(left['probability'], right['probability']) < 0.7:
        return None
    before = {w.channel: w for w in prev.words}
    votes = tuple(_middle_word(streams[w.channel], before[w.channel], w) for w in nxt.words)
    if not all(votes) or len({v.key for v in votes}) != 1:
        return None
    # Recurrence only checks context. Never copy a lyric across repetitions.
    label = max(votes, key=lambda v: v.probability).units[0]
    phrase = (left['text'].casefold(), label.casefold(), right['text'].casefold())
    if phrase not in phrases or len(set(phrase)) < 2:
        return None
    a = median(w.start for w in votes)
    b = median(w.end for w in votes)
    p = median(w.probability for w in votes)
    if (
        p < 0.30
        or a >= b
        or sum(min(w.end, slot.end) - max(w.start, slot.start) > 0.02 for w in votes) < 2
        or any(abs(v.start - a) > 0.2 or abs(v.end - b) > 0.2 for v in votes)
    ):
        return None
    row = dict(
        noteId=slot.id,
        text=label,
        start=a,
        end=b,
        onset=slot.start,
        support=3,
        channels=sorted(before),
        basis='bracketed-word',
        probability=round(p, 4),
    )
    return Match((prev.indices[-1] + 1,), votes, (row,), 0.0)


def _close_word_gaps(matches, attacks, streams):
    """Rescue an attested syllable with poor timing, never an unobserved one."""
    if len(streams) != 3 or len(matches) < 5:
        return matches
    phrases = set()
    for left, peak, right in zip(matches, matches[1:], matches[2:]):
        run = (left, peak, right)
        if (
            all(len(m.rows) == 1 and len(m.words) >= 2 for m in run)
            and right.rows[0]['start'] - left.rows[0]['end'] <= 2
        ):
            phrases.add(tuple(m.rows[0]['text'].casefold() for m in run))
    out = []
    for prev, nxt in zip(matches, matches[1:]):
        out.append(prev)
        j = prev.indices[-1] + 1
        if nxt.indices[0] == j + 1 and attacks[j].writable:
            middle = _bracketed(prev, nxt, attacks[j], streams, phrases)
            if middle and _compatible(prev, middle, attacks) and _compatible(middle, nxt, attacks):
                out.append(middle)
    return out + [matches[-1]]


def _phrase_groups(clusters, attacks, onsets):
    """Recover a misplaced internal word boundary, never a missing syllable.

    After silence, two consecutive unsplit words can be one attack short
    and one over. Require the same channels to hear the whole expression
    and an uninterrupted run with exactly one attack per unit.
    """
    groups = sorted((g for g in clusters if len(g) >= 2), key=lambda g: g[0].start)
    for left, right in zip(groups, groups[1:]):
        count = len(left[0].units)
        if (min(count, len(right[0].units)) < 2 or any(w.clocks for w in left+right)):
            continue
        pairs = [(a, b) for a in left for b in right
                 if a.channel == b.channel and a.line == b.line and abs(a.end-b.start) < .08]
        if len(pairs) < 2:
            continue
        start = median(a.start for a, _ in pairs)
        edge = median(b.start for _, b in pairs)
        stop = median(b.end for _, b in pairs)
        i = bisect_left(onsets, start-.1)
        j = bisect_left(onsets, stop-.035)
        if (j-i != count+len(right[0].units) or (i and onsets[i]-attacks[i-1].end < .25)
                or abs(onsets[i+count-1]-edge) > .08 or not 0 < onsets[i+count]-edge < .35
                or any(abs(b.start-a.end) > .09 for a, b in zip(attacks[i:j-1], attacks[i+1:j]))):
            continue
        yield tuple(Word(a.channel, a.line, a.units+b.units, max(a.start, onsets[i]), b.end,
                         min(a.probability, b.probability), a.clean and b.clean) for a, b in pairs)


def _after_breath(placed, attacks):
    """A long ASR word can start on the last vowel *before* a breath.

    Only move an unsplit group if the following word also has another
    supported attack in its own window. Explicit syllable times win.
    """
    rows = [row for m in placed for row in m.rows]
    pos = 0
    for current, following in zip(placed, placed[1:]):
        pos += len(current.rows)
        if (len(current.rows) < 2 or current.rows[0]['basis'] != 'note-within-asr-word'
                or len(following.rows) != 1 or following.rows[0]['basis'] != 'asr-word'
                or min(len(current.words), len(following.words)) < 2
                or following.indices[0] != current.indices[-1]+1):
            continue
        i, j = current.indices[0], following.indices[0]+1
        if (not i or j >= len(attacks) or not attacks[j].writable
                or (pos+1 < len(rows) and rows[pos+1]['onset'] <= attacks[j].start)):
            continue
        old = attacks[i]
        new = attacks[i+1:j+1]
        word = following.rows[0]
        if (old.start-attacks[i-1].end > .08 or new[0].start-old.end < .24
                or new[0].score_start-old.score_start < old.end-old.start+.12
                or not word['start'] <= new[-1].start <= word['end']-.08
                or any(not -.001 <= b.start-a.end <= .1 or b.score_start <= a.score_start
                       for a, b in zip(new, new[1:]))):
            continue
        start = pos-len(current.rows)
        rows[start:pos+1] = [dict(r, noteId=a.id, onset=a.start, start=a.start, end=a.end,
                                  basis='after-breath') for r, a in zip(rows[start:pos+1], new)]
    return rows


def align_words(notes: list[dict], timing: list[dict], streams: dict[str, dict]) -> list[dict]:
    """Return monotonic annotations without changing the score, timing or ASR."""
    if not notes or not streams or not timing:
        return []
    # An isolated aspirated pickup still carries a word. Only make its
    # text eligible when all three channels can confirm a single unit.
    pickups = {n['id'] for prev, n, nxt in zip(notes, notes[1:], notes[2:])
               if len(streams) == 3 and n.get('id') and n.get('origin') == 'transcribed'
               and n.get('vocalDelivery') == 'spoken' and n.get('duration', 1) <= .5
               and not n.get('lyric') and not n.get('locked') and not nxt.get('vocalDelivery')
               and n['start']-prev['start']-prev['duration'] >= 1
               and n['start']+n['duration'] == nxt['start']}
    attacks = _attacks([dict(n, vocalDelivery=None) if n.get('id') in pickups else n for n in notes], timing)
    onsets = [a.start for a in attacks]
    clusters = _clusters(w for w in _words(streams) if w.probability >= 0.54)
    clusters.extend(list(_phrase_groups(clusters, attacks, onsets)))
    matched = [
        m
        for words in clusters
        if len(words) > 1 or words[0].probability >= 0.97
        for m in _match(words, attacks, onsets)
        if not any(r['noteId'] in pickups for r in m.rows)
        or (len(m.rows) == 1 and len(m.words) == 3 and m.rows[0]['probability'] >= .95)
    ]
    agreed = list(_filter_competition([m for m in matched if len(m.words) >= 2]))
    trusted = _best_path(agreed, attacks)
    singles = [m for m in matched if len(m.words) == 1 and _strong_single(m, trusted, attacks)]
    candidates = _best_path(list(_filter_competition(agreed + singles)), attacks)
    placed = _close_word_gaps(candidates, attacks, streams)
    return [row for row in _after_breath(placed, attacks) if row['noteId'] not in pickups
            or (row['basis'] == 'asr-word' and row['support'] == 3 and row['probability'] >= .95)]
