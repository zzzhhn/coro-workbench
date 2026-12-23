"""Disambiguate neighboring attacks and short pitch bends on a verified vocal grid."""
from __future__ import annotations

from collections import Counter

import numpy as np

from .vocal_grid import LEAD, MIX


def percussive_words(f, line):
    """A burst of consonants with fleeting, moving vowels between them.

    Each syllable needs separate attacks on both tracks. A settled vowel,
    even a short one, interrupts the group. Keep the decoder's pitch for
    audition and correction, and only change how the word is delivered.
    """
    if f.step > .18:
        return
    burst = []
    for n in line.ordered():
        i = int(n.start)
        if (n.spoken or n.reason or n.start != i or n.end-i != 1
                or min(f.raw[:2, i]) <= 0 or f.activity[MIX, i] < 8 or f.activity[LEAD, i] < 12):
            burst.clear()
            continue
        voice = f.voiced[:2, i]
        present = voice > 0
        lead = voice[LEAD, present[LEAD]]
        if (len(lead) < 2 or np.max(present.sum(axis=1)) >= 9 or
                np.max((abs(voice-n.midi) < .55).sum(axis=1)) >= 7):
            burst.clear()
            continue
        if burst and burst[-1][0].end != i:
            burst.clear()
        burst.append((n, np.ptp(lead) >= 2))
        if len(burst) >= 3 and any(moving for _, moving in burst[-3:]):
            for word, _ in burst[-3:]:
                word.spoken = True
                word.reason = 'spoken-burst'


def _one_attack(f, line):
    """An isolated gate and a continuation from a repeat can be the same word."""
    notes = line.ordered()
    for prev, left, right in zip(notes, notes[1:], notes[2:]):
        if (line.slots.get(left.start) is not left or 'return' not in (left.reason, right.reason)
                or any(v.key in line.linked for v in (prev, left, right))
                or left.start % 1 or left.end != right.start or right.start-left.start != 1
                or left.midi != right.midi or left.spoken or right.spoken):
            continue
        i, j, pitch = int(left.start), int(right.start), left.midi
        first, second = (np.sum(abs(f.raw[:, k]-pitch) < .7) for k in (i, j))
        # A change of pitch before the first consonant of an established
        # run may be its approach. A separate dip would be a distinct word.
        if (left.reason == 'return' and not first and right.reason == 'reattack' and second
                and f.curve[MIX, i, 1] < 4):
            del line.slots[i]
            continue
        if first < 2 or second or f.curve[MIX, j, 1] >= 6 or f.activity[MIX, j] > 10:
            continue
        # Time a late landing to the second slot only if the previous note
        # is actually still present in the first. Keep its original event id.
        key = next((n.key for n in (left, right) if not n.key.startswith('vowel-')), None)
        body = f.voiced[MIX, i, :5]
        body = body[body > 0]
        late = (line.slots.get(prev.start) is prev and prev.end == i and not prev.spoken and prev.midi != pitch
                and len(body) >= 3 and abs(np.median(body)-prev.midi) < .65 and abs(f.core[MIX, j]-pitch) < .55)
        del line.slots[i], line.slots[j]
        if late:
            prev.end = j
        line.put(j if late else i, pitch, right.end, 'shared-attack', key=key)


def _centres(f, line):
    """Use a local centre before a bend and leave settled chromatic notes alone."""
    notes = line.ordered()
    counts = Counter(n.midi for n in notes if not n.spoken and n.end-n.start >= 1)
    for index, n in enumerate(notes):
        i, m = int(n.start), n.midi
        if n.spoken or n.start != i or n.end-i > 3 or n.reason not in ('', 'return'):
            continue
        voiced = f.voiced[MIX, i:int(n.end)].reshape(-1)
        voiced = voiced[voiced > 0]
        if not len(voiced):
            continue
        pitch = round(np.median(voiced[:7]))
        centres, raw = f.core[:, i], f.raw[:, i]
        separated = abs(centres[LEAD]-m) < .62 and abs(raw[LEAD]-m) < .6
        if (pitch != m and not separated and 38 <= pitch <= 84 and abs(pitch-m) < 6
                and np.sum(abs(voiced[:8]-pitch) < .53) >= 6 and np.sum(abs(centres-pitch) < .6) >= 2
                and (np.sum(abs(voiced-m) < .5) <= 1 or
                     (np.sum(abs(raw-pitch) < .55) >= 2 and np.mean(abs(voiced-pitch) < .65) > .6))):
            line.put(i, pitch, n.end, 'centre')
            continue
        # The pitch inventory may resolve a brief, uncertain inflection.
        # It never overrules a sustained note or two close pitch estimates.
        if (separated or np.sum(abs(raw-m) < .22) >= 2 or np.sum(abs(voiced-m) < .45) >= 7
                or (abs(centres[MIX]-m) < .41 and np.any(abs(centres[1:]-m) < .44))):
            continue
        nearby = {v.midi for v in notes[max(0, index-5):index+6] if 0 < abs(v.start-i) <= 3 and not v.spoken}
        for p in (m-1, m+1):
            if not nearby or counts[p] < max(10, counts[m]*4):
                continue
            early, median = np.median(voiced[:4]), np.median(voiced)
            if ((len(voiced) <= 5 and abs(median-p) < .95 and p in nearby)
                    or (abs(early-p) < .54 and abs(median-p) < .82 and np.any(abs(raw-p) < .65))):
                line.put(i, p, n.end, 'inflection')
                break


def _rearticulate(f, line):
    """Recheck separate consonants inside a run of written eighth notes."""
    notes = line.ordered()
    source = dict(line.slots)
    for index, n in enumerate(notes):
        i, pitch = int(n.start+1), n.midi
        if n.spoken or n.start % 1 or n.end-i != 1 or n.reason or i in source or i >= len(f.t):
            continue
        nearby = [e for e in notes[max(0, index-6):index+7] if abs(e.start-i) < 6]
        if len(nearby) < 6 or any(e.spoken for e in nearby):
            continue
        votes = np.sum(abs(f.raw[:, i]-pitch) < .72)
        hits = np.sum(abs(f.voiced[:, i]-pitch) < .70, axis=1)
        if hits[MIX] < 2 or max(hits[1:]) < 2:
            continue
        if votes >= 2 and min(f.novel[MIX, i], f.novel[LEAD, i]) > 8 and f.activity[MIX, i] > 6:
            line.put(i, pitch, i+1, 'new-vowel')
            continue
        # Require at least three similar gestures on like subdivisions,
        # with direct reattacks in at least two and sound at every insertion.
        cells = [k for k in range(i-8, i+9, 4) if 0 <= k < len(f.t) and k-1 in source
                 and source[k-1].midi == pitch and not source[k-1].spoken and not source[k-1].reason
                 and source[k-1].end == k+1 and f.novel[MIX, k] > 5 and f.activity[MIX, k] > 5
                 and f.novel[LEAD, k] > 5]
        if i in cells and len(cells) >= 3 and sum(np.any(abs(f.raw[:, k]-pitch) < .72) for k in cells) >= 2:
            line.put(i, pitch, i+1, 'pulse')


def _releases(f, line):
    """Separate a sung core from a noisy final consonant or a short dropout.

    Duet holds and repeated consonants have independent release decisions.
    Leave those, melismas and changes of delivery alone. The editor keeps
    the recording clock even when the written vowel is a little shorter.
    """
    notes = line.ordered()
    for j, (n, following) in enumerate(zip(notes, notes[1:])):
        if (n.spoken or following.spoken or n.reason in ('linked', 'sustain', 'reattack')
                or n.start % 1 or n.end % 1 or following.start % 1):
            continue
        i, end, after = int(n.start), int(n.end), int(following.start)
        if i < 1 or after >= len(f.t):
            continue
        length = end-i
        if length != 1 and not 4 <= length <= 8:
            continue
        support = np.mean(abs(f.voiced[:, i:end+1] - n.midi) < .75, axis=2)
        mixed, partner = support[MIX], support[1:].max(axis=0)
        if length == 1:
            # A brief gap between neighbouring eighths often belongs to
            # the vowel. Only fill it with a local continuation, never
            # over a fresh attack or through a new unvoiced phrase.
            if after-i < 2 or min(mixed[0], partner[0]) < .38 or np.any(f.raw[:, end]):
                continue
            if (min(mixed[1], partner[1]) >= .35 or
                    (after-i <= 3 and min(mixed[0], partner[0]) >= .65 and
                     partner[1] >= .15 and f.activity[MIX, end] < 6)):
                n.end += 1
                if not n.reason:
                    n.reason = 'vowel-release'
            continue
        if (following.start-end > 2 or np.max(np.minimum(mixed[:2], partner[:2])) < .5 or
                mixed[-2] > .2 or partner[-2] >= .5 or f.activity[MIX, after] < 8):
            continue
        # Demand a local pattern of articulated words. A brief loss of
        # periodicity during an isolated long note is not a breath.
        nearby = notes[max(0, j-5):j+5]
        if sum(not v.spoken and abs(v.start-i) <= 10 and v.end-v.start <= 2 for v in nearby) < 3:
            continue
        sounding = np.flatnonzero(np.maximum(mixed[:-1], partner[:-1]) >= .45)
        release = max(2, int(sounding[-1])+1)
        if release < length:
            n.end = i + release
            if not n.reason:
                n.reason = 'vowel-release'


def refine(field, line):
    _one_attack(field, line)
    _centres(field, line)
    _rearticulate(field, line)
    _releases(field, line)
    notes = line.ordered()
    for n, next_word in zip(notes, notes[1:]):
        # Rounding the next onset must not leave a half-slot stutter gap.
        if (not n.spoken and not next_word.spoken and not n.reason and next_word.reason == 'attack'
                and n.end < next_word.start == n.start+1 and n.midi == next_word.midi):
            n.end = next_word.start
