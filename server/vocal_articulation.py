"""Disambiguate neighboring attacks and short pitch bends on a verified vocal grid."""
from __future__ import annotations

from collections import Counter

import numpy as np

from .vocal_grid import BACKING, LEAD, MIX


def spoken_returns(f, line, clock):
    """Recover a masked middle syllable after two matching three-word calls.

    The first two calls supply the rhythm, never a pitch or an attack. In
    the return, require independent movement over a steady partner, a new
    consonant and an existing *later* attack for the last word. This keeps
    a sung answer or a portamento from inheriting the delivery of a call.
    """
    notes = line.ordered()
    heard = {r['noteId']: r['sourceStartSeconds'] for r in clock if r['sourceIds']}
    for j in range(6, len(notes)-1):
        if notes[j].spoken or not notes[j-1].spoken:
            continue
        group = notes[j-6:j+2]
        if (not all(n.spoken for n in group[:6]) or group[-1].spoken
                or any(n.start % 1 or n.key not in heard or n.key in line.linked
                       or line.slots.get(n.start) is not n for n in group)
                or any(n.end != m.start for n, m in zip(group, group[1:]))
                or any(n.reason for n in group[-2:])):
            continue
        a, b, c = (int(group[k].start) for k in (0, 3, 6))
        width = b-a
        if (not 3 <= width <= 8 or c-b != width or group[-1].end != c+width
                or c+width > len(f.t) or not line.reserved.isdisjoint(range(a, c+width))):
            continue
        # Use the attack clock before rounding. A global phase correction
        # can push the same consonant across a half-slot in both repetitions.
        attacks = [round((heard[n.key]-f.t[0])/f.step) for n in group]
        offsets = [k-a for k in attacks[:3]]
        if (offsets != [k-b for k in attacks[3:6]] or not 0 == offsets[0] < offsets[1] < offsets[2] < width
                or attacks[6:] != [c, c+offsets[2]] or any(abs(k-n.start) > 1 for n, k in zip(group, attacks))):
            continue
        mid, last = c+offsets[1], attacks[-1]
        centres = f.core[LEAD, np.array([a, b, c])[:, None] + offsets]
        if (np.any(centres < 38) or np.any(centres > 84) or np.max(np.ptp(centres, axis=0)) > 2.5
                or min(np.ptp(centres, axis=1)) < 3):
            continue
        carrier = round(centres[-1, -1])
        moving = f.voiced[LEAD, mid:c+width].ravel()
        moving = moving[moving > 0]
        if (len(moving) < 8 or np.ptp(moving) < 3 or abs(centres[-1, 1]-carrier) < 1.5
                or np.mean(abs(f.voiced[BACKING, mid:c+width]-carrier) < .7) < .55
                or np.mean(abs(f.voiced[MIX, mid:c+width]-carrier) < .7) < .5):
            continue
        peak = f.peak[MIX, mid]
        if (f.activity[LEAD, mid] < 8 or f.novel[LEAD, mid] < 7 or f.curve[LEAD, mid, 1] < 4
                or f.activity[MIX, mid] < 5 or abs(f.peak[LEAD, mid]-peak) > .04
                or not heard[group[-2].key]+.035 <= peak <= heard[group[-1].key]-.035):
            continue
        for word in group:
            del line.slots[word.start]
        positions = [*attacks[:-1], mid, last, c+width]
        words = [*group[:-1], None, group[-1]]
        for word, start, end in zip(words, positions, positions[1:]):
            line.put(start, word.midi if word else round(centres[-1, 1]), end, 'spoken-pattern',
                     key=word.key if word else None, spoken=True)


def spoken_pickups(f, line, clock):
    """An unpitched attack can precede a rapid run of measured speech.

    A breath alone is not a word. Look for a separate strong dip and
    consonant on both tracks, then a fresh attack at the spoken downbeat.
    No decoded pitch, lexical content or extra harmony is attributed to it.
    """
    if f.step > .18:
        return
    notes = line.ordered()
    time = {r['noteId']: r for r in clock}
    for j, prior in enumerate(notes[:-4]):
        group = notes[j+1:j+5]
        first = group[0]
        if (prior.spoken or first.start-prior.end < 3 or any(n.reason for n in group[:3])
                or any(not n.spoken or n.start % 1 or n.key not in time
                       or n.key in line.linked or not time[n.key]['sourceIds'] for n in group)
                or any(n.end != m.start or not 1 <= n.end-n.start <= 2 for n, m in zip(group, group[1:]))):
            continue
        i = int(first.start)-1
        if (i < 1 or i in line.reserved or i+1 >= len(f.t) or np.any(f.raw[:, i]) or np.any(f.voiced[:, i])
                or max(f.activity[BACKING, i:i+2]) > 4 or f.curve[BACKING, i, 5] > -18):
            continue
        peak = f.peak[MIX, i]
        if (peak < 0 or any(r['sourceEndSeconds'] > peak-f.step for r in clock
                           if r['sourceStartSeconds'] < time[first.key]['sourceStartSeconds']) or
                not .8*f.step <= time[first.key]['sourceStartSeconds']-peak <= 1.6*f.step
                or abs(peak-f.peak[LEAD, i]) > .025 or abs(peak-f.t[i]) > .4*f.step
                or min(f.activity[:2, i]) < 14 or min(f.curve[:2, i, 1]) < 8
                or min(f.curve[:2, i, 5]) < -12 or min(f.novel[:2, i]) < 7
                or min(f.activity[:2, i+1]) < 8 or min(f.novel[:2, i+1]) < 8
                or min((f.voiced[:2, i+1] > 0).sum(axis=1)) < 5):
            continue
        # The editable x note requires a staff position; use the adjacent
        # word's position. The measured attack has no pitch or decoder ID.
        line.put(i, first.midi, i+1, 'spoken-pickup', spoken=True)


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


def reopen_attacks(f, line, clock, recovered):
    """Undo a same-pitch merge only if every source event is still audible."""
    rows = {r['noteId']: r for r in clock}
    notes = line.ordered()
    for n, after in zip(notes, notes[1:]):
        if (n.reason or n.spoken or n.start % 1 or n.key in recovered or n.key not in rows
                or line.slots.get(n.start) is not n):
            continue
        row = rows[n.key]
        ids = row['sourceIds']
        if len(ids) < 2 or len(set(ids)) != len(ids):
            continue
        start = int(n.start)
        stop = start+len(ids)
        if (stop >= len(f.t) or not line.reserved.isdisjoint(range(start, stop))
                or n.end not in (stop, stop-1) or (n.end < stop and after.start != n.end)):
            continue
        # A crowded last attack can have pushed the following word one
        # slot early. Allow it to move only with its own timed landing.
        move = after.start < stop
        if move and (after.start != stop-1 or after.end < stop+1 or after.reason or after.spoken
                     or after.key not in rows or after.key in recovered or after.midi == n.midi
                     or abs(rows[after.key]['sourceStartSeconds']-f.t[stop]) > .5*f.step
                     or abs(f.core[LEAD, stop]-after.midi) > .65 or abs(f.raw[LEAD, stop]-after.midi) > .65):
            continue
        hits = []
        for slot, key in enumerate(ids, start):
            event = next((e for name, e in f.witnesses(slot, n.midi, False) if name == key), None)
            if (not event or event['start'] < row['sourceStartSeconds']-.01 or event['end'] > row['sourceEndSeconds']+.01
                    or (hits and event['start'] < hits[-1]['end']-.001)
                    or min(f.activity[:2, slot]) < 8 or min(f.curve[:2, slot, 1]) < 5
                    or (hits and max(f.novel[:2, slot]) < 7)
                    or max(abs(f.raw[:2, slot]-n.midi)) > .75
                    or min(np.sum(abs(f.voiced[:2, slot]-n.midi) < .75, axis=1)) < 2):
                break
            hits.append(event)
        if len(hits) != len(ids):
            continue
        if move:
            del line.slots[after.start]
            line.put(stop, after.midi, after.end, 'following-word', key=after.key)
        for slot, (key, event) in enumerate(zip(ids, hits), start):
            line.put(slot, n.midi, slot+1, 'separate-attacks')
            line.fragments[line.slots[slot].key] = key, event


def bent_releases(f, line):
    """A solo can slide all the way into another singer's held pitch.

    A second gate in the isolated decode isn't enough to split the turn.
    Require a continuous excursion, an already sounding partner, and no
    joint attack or dip where the lead decoder switched to the partner.
    """
    notes = line.ordered()
    for left, right in zip(notes, notes[1:]):
        if (left.spoken or right.spoken or left.reason or right.reason or left.end != right.start
                or left.start % 1 or right.start % 1 or right.end % 1
                or line.slots.get(left.start) is not left or not 3 <= abs(left.midi-right.midi) <= 9):
            continue
        i, j, k = int(left.start), int(right.start), int(right.end)
        pad = right.midi
        if (k > len(f.t) or min(j-i, k-j) < 2 or (k-i)*f.step > .9
                or f.raw[MIX, j] or f.raw[BACKING, j] or abs(f.raw[LEAD, j]-pad) > .75
                or abs(f.raw[LEAD, i]-left.midi) > .75 or max(f.activity[:2, j]) > 6
                or max(f.curve[:2, j, 1]) > 3):
            continue
        # The other voice must hold this pitch on both sides. A real
        # landing already settled at the second onset keeps its own gate.
        if (min(np.mean(abs(f.voiced[side, a:b]-pad) < .7) for side in (MIX, BACKING)
                for a, b in ((i, j), (j, k))) < .35
                or np.mean(abs(f.voiced[LEAD, j]-pad) < .7) >= .25):
            continue
        contour = f.voiced[LEAD, i:k].ravel()
        sounding = contour[contour > 0]
        if (len(sounding) < .9*len(contour) or np.any(f.voiced[LEAD, j-1:j+1] == 0)
                or max(abs(np.diff(sounding))) > 1.25 or abs(sounding[-1]-pad) > .8
                or np.sum(abs(sounding-left.midi) < .7) < 5):
            continue
        # A curved vowel has no second target. Use its time-weighted centre
        # only if actually heard in the attack; don't invent a passing tone.
        centre = round(float(np.mean(sounding)))
        if abs(centre-left.midi) > 3 or np.sum(abs(f.voiced[LEAD, i]-centre) < .8) < 3:
            continue
        line.joined[left.key] = right.key
        del line.slots[j]
        line.put(i, centre, k, 'bent-release')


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


def _centres(f, line, *, foreground_only=False):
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
        centres, raw = f.core[:, i], f.raw[:, i]
        if foreground_only:
            # Do not use a third singer's pitch or the key inventory to
            # break a tie between the actual vowel and its notation.
            pitch = round(centres[MIX])
            if (38 <= pitch <= 84 and 0 < abs(pitch-m) <= 2
                    and max(abs(centres[:2]-pitch)) < .45
                    and min(np.sum(abs(f.voiced[:2, i]-pitch) < .55, axis=1)) >= 6
                    and max(np.sum(abs(f.voiced[:2, i:int(n.end)]-m) < .5, axis=(1, 2))) <= 1):
                line.put(i, pitch, n.end, 'centre')
            continue
        # A short fall can put the gate average a semitone below its vowel.
        # Require an established tone at the start, a local restatement and
        # no independent attack on the lower pitch in the combined voice.
        pitch = round(centres[MIX])
        if (pitch == m+1 and n.end-i >= 2 and i+1 < f.core.shape[1]
                and not raw[MIX] and abs(raw[LEAD]-m) < .65
                and abs(centres[LEAD]-pitch) < .45 and np.sum(abs(f.voiced[LEAD, i, :10]-pitch) < .55) >= 8
                and np.sum(abs(f.voiced[MIX, i]-pitch) < .55) >= 3
                and abs(f.core[LEAD, i+1]-m) < .45 and counts[pitch] >= max(8, 2*counts[m])
                and any(not v.spoken and v.midi == pitch and v.start-i <= 8 for v in notes[index+1:index+5])):
            line.put(i, pitch, n.end, 'falling-vowel')
            continue
        pitch = round(np.median(voiced[:7]))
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


def _rearticulate(f, line, *, foreground_only=False):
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
        votes = np.sum(abs(f.raw[:2 if foreground_only else 3, i]-pitch) < .72)
        hits = np.sum(abs(f.voiced[:, i]-pitch) < .70, axis=1)
        if hits[MIX] < 2 or max(hits[1:]) < 2 or (foreground_only and hits[LEAD] < 2):
            continue
        if votes >= 2 and min(f.novel[MIX, i], f.novel[LEAD, i]) > 8 and f.activity[MIX, i] > 6:
            line.put(i, pitch, i+1, 'new-vowel')
            continue
        if foreground_only:
            continue
        # Require at least three similar gestures on like subdivisions,
        # with direct reattacks in at least two and sound at every insertion.
        cells = [k for k in range(i-8, i+9, 4) if 0 <= k < len(f.t) and k-1 in source
                 and source[k-1].midi == pitch and not source[k-1].spoken and not source[k-1].reason
                 and source[k-1].end == k+1 and f.novel[MIX, k] > 5 and f.activity[MIX, k] > 5
                 and f.novel[LEAD, k] > 5]
        if i in cells and len(cells) >= 3 and sum(np.any(abs(f.raw[:, k]-pitch) < .72) for k in cells) >= 2:
            line.put(i, pitch, i+1, 'pulse')


def _releases(f, line, *, foreground_only=False):
    """Separate a sung core from a noisy final consonant or a short dropout.

    Duet holds and repeated consonants have independent release decisions.
    Leave those, melismas and changes of delivery alone. The editor keeps
    the recording clock even when the written vowel is a little shorter.
    """
    notes = line.ordered()
    for j, (n, following) in enumerate(zip(notes, notes[1:])):
        if (n.spoken or following.spoken or n.reason in ('linked', 'sustain', 'reattack', 'separate-attacks')
                or n.start % 1 or n.end % 1 or following.start % 1):
            continue
        i, end, after = int(n.start), int(n.end), int(following.start)
        if i < 1 or after >= len(f.t):
            continue
        length = end-i
        # A short neighbour may crest and release within the first
        # subdivision. Don't sustain a synthetic vowel over the breath
        # before a fresh attack back on the previous pitch.
        if (length == 2 and not n.reason and j and end == after and notes[j-1].end == i
                and not notes[j-1].spoken and notes[j-1].midi == following.midi
                and 1 <= abs(n.midi-following.midi) <= 3 and min(f.activity[:2, after]) > 10
                and max(abs(f.raw[:2, i]-n.midi)) < .65 and not np.any(f.raw[:2, i+1])):
            crest, gap = f.voiced[:2, i], f.voiced[:2, i+1]
            if (np.max(abs(crest[:, :3]-following.midi)) < .65
                    and np.min(np.sum(abs(crest-n.midi) < .65, axis=1)) >= 3
                    and np.max(np.mean(gap > 0, axis=1)) <= .25
                    and not np.any(abs(gap-n.midi) < .65)):
                n.end -= 1
                n.reason = 'vowel-release'
                continue
        # A final fricative can share the note decoder's gate. When both
        # vocal tracks have gone unvoiced and dropped well below the onset,
        # leave room for the consonant before the next strong attack.
        if (length == 3 and not n.reason and end == after and min(f.activity[:2, after]) > 10
                and np.mean(abs(f.voiced[:2, i]-n.midi) < .6, axis=1).min() > .6
                and np.sum(f.voiced[:, i+1:end] > 0, axis=(1, 2)).max() <= 1
                and min(f.curve[:2, i, 5]-f.curve[:2, end-1, 5]) > 10):
            n.end -= 1
            n.reason = 'vowel-release'
            continue
        if length != 1 and not 4 <= length <= 8:
            continue
        support = np.mean(abs(f.voiced[:, i:end+1] - n.midi) < .75, axis=2)
        mixed = support[MIX]
        partner = support[LEAD] if foreground_only else support[1:].max(axis=0)
        if length == 1:
            # When another voice takes over the contour the recovered
            # syllable can lose its second half. Independent clocks must
            # agree on the release and the subsequent repeated attack.
            if (not foreground_only and n.reason == 'attack' and after == i+2 and following.midi == n.midi
                    and not np.any(f.raw[[MIX, BACKING], end]) and f.raw[LEAD, end]
                    and abs(f.raw[LEAD, end]-n.midi) > 2 and abs(f.core[MIX, end]-f.core[LEAD, end]) < .6
                    and min(mixed[0], support[BACKING, 0]) >= .6
                    and max(abs(f.raw[[MIX, BACKING], after]-n.midi)) < .6):
                hits = [(key, e) for key, e in f.witnesses(i, n.midi, False)
                        if not key.startswith('lead-') and abs(e['end']-f.t[after]) < .35*f.step]
                if len(hits) == 2 and abs(hits[0][1]['start']-hits[1][1]['start']) < .04:
                    n.end = after
                    line.fragments[n.key] = hits[0]
                    continue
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


def _scooped_turn(f, i, base):
    """A moving vowel can miss the pitch test on its first subdivision.

    Require a timed return to the previous note and a real *separate*
    attack in two decodes. The decoder labels the tip of a scoop; the
    written pitch follows the centre of the voiced part of the turn.
    """
    target = round(f.raw[MIX, i])
    if (not 2 <= abs(target-base) <= 5 or f.activity[MIX, i] < 8 or f.novel[MIX, i] < 8
            or abs(f.raw[MIX, i+2]-base) > .65 or abs(f.raw[MIX, i-2]-base) > .65
            or np.any(f.raw[:, i+1])):
        return None
    witnesses = list(f.witnesses(i, target, False))
    if len(witnesses) < 2 or not witnesses[0][0].startswith('game-'):
        return None
    first = witnesses[0][1]
    centres = []
    for key, e in witnesses:
        side = MIX if key.startswith('game-') else LEAD if key.startswith('lead-') else BACKING
        if (abs(e['start']-first['start']) > .04 or abs(e['start']-f.t[i]) > .4*f.step
                or abs(e['end']-f.t[i+2]) > .4*f.step or f.activity[side, i] < 7):
            return None
        body = f.voiced[side, i:i+2].ravel()
        v = body[body > 0]
        if (len(v) < max(7, len(body)*.45) or abs(v[0]-base) > .75 or abs(v[-1]-target) > .8
                or np.max(abs(np.diff(v))) > 1 or np.mean(np.diff(v)*np.sign(target-base) >= -.15) < .8):
            return None
        centres.append(round(np.median(v)))
    if len(set(centres)) == 1 and centres[0] != base:
        return centres[0], witnesses[0]


def close_phrases(f, line, clock):
    """Resolve holes left by a shortened gate against the two source clocks.

    The isolated singer can carry a vowel across an unrelated backing
    consonant or have a second, moving note under one mixed event. Require
    the isolated event itself and local voicing; a rest alone is no cue.
    """
    rows = {r['noteId']: r for r in clock}
    notes = line.ordered()
    for n, after in zip(notes, notes[1:]):
        if (n.spoken or after.spoken or n.reason not in ('', 'inflection', 'vowel-release')
                or n.start % 1 or n.end % 1 or after.start % 1 or after.key in line.linked
                or n.key not in rows or n.key in line.fragments or n.key in line.joined):
            continue
        i, j, k = map(int, (n.start, n.end, after.start))
        row = rows[n.key]
        if (k >= len(f.t) or not line.reserved.isdisjoint(range(i, k)) or not row['sourceIds']
                or abs(row['sourceStartSeconds']-f.t[i]) > .6*f.step):
            continue
        if j-i == k-j == 2 and n.midi == after.midi and not n.reason:
            turn = _scooped_turn(f, j, n.midi)
            if turn and row['sourceEndSeconds'] <= turn[1][1]['start']+.025:
                line.put(j, turn[0], k, 'scooped-turn')
                line.fragments[line.slots[j].key] = turn[1]
            continue
        # A final consonant can last as long as the pitched syllable. Keep
        # the source clock intact and give the singer the actual release.
        if (j-i == 2 and k-j >= 1 and row['sourceEndSeconds'] <= f.t[i]+1.3*f.step
                and not np.any(f.voiced[:2, i+1]) and not np.any(f.raw[:2, i+1])
                and min(np.sum(f.voiced[:2, i] > 0, axis=1)) >= 5):
            n.end = i+1
            n.reason = 'vowel-release'
            continue
        if k-j == 1 and j-i == 1 and not n.reason and not f.raw[LEAD, j]:
            lead = next((e for name, e in f.witnesses(i, n.midi, False) if name.startswith('lead-')), None)
            if (lead and abs(lead['start']-row['sourceStartSeconds']) <= .04
                    and lead['end'] >= f.t[k]-.25*f.step and abs(lead['midiFloat']-n.midi) < .5
                    and min(np.sum(abs(f.voiced[:2, i]-n.midi) < .75, axis=1)) >= 4
                    and max(abs(f.voiced[LEAD, j, :2]-n.midi)) < .55 and f.activity[LEAD, j] < 6
                    and not (f.raw[MIX, j] and abs(f.raw[MIX, j]-n.midi) >= .7)):
                n.end = k
                n.reason = 'vowel-release'
            continue
        if (k-j != 2 or j-i < 2 or n.reason != 'vowel-release' or f.raw[MIX, j]
                or row['sourceEndSeconds'] < f.t[k]-.4*f.step):
            continue
        pitch = round(f.core[LEAD, j])
        if (not min(n.midi, after.midi) < pitch < max(n.midi, after.midi)
                or abs(n.midi-after.midi) > 5 or abs(f.raw[LEAD, j]-pitch) > .6
                or min(np.sum(abs(f.voiced[:2, j]-pitch) < .6, axis=1)) < 6
                or min(np.sum(abs(f.voiced[:2, j-1]-n.midi) < .6, axis=1)) < 6):
            continue
        hit = next(((key, e) for key, e in f.witnesses(j, pitch, False) if key.startswith('lead-')), None)
        if (hit and abs(hit[1]['start']-f.t[j]) <= .4*f.step and abs(hit[1]['end']-f.t[k]) <= .4*f.step
                and not np.any(f.raw[:2, j+1]) and min(f.novel[:2, j]) >= 5):
            line.put(j, pitch, k, 'inner-step')
            line.fragments[line.slots[j].key] = hit


def delayed_glides(f, line):
    """A word can attack on the old pitch and slide to its target later.

    Before splitting it into steps, require one decoded mixed attack on the
    target and an uninterrupted transition on two contours. Keep the early
    recorded consonant; it is only the written landing that moves.
    """
    notes = line.ordered()
    for a, b in zip(notes, notes[1:]):
        i = int(a.end)
        if (a.reason or b.reason or a.spoken or b.spoken or a.end != i or a.end-a.start != 1
                or b.start not in (i, i+1) or not 2 <= b.end-i <= 4 or b.end % 1
                or i < 1 or i+1 >= len(f.t) or not 2 <= abs(a.midi-b.midi) <= 5
                or not line.reserved.isdisjoint((i-1, i, i+1))):
            continue
        if (abs(f.raw[MIX, i-1]-a.midi) > .6 or abs(f.raw[MIX, i]-b.midi) > .6
                or f.raw[MIX, i+1] or f.novel[MIX, i] >= 6 or f.activity[MIX, i] < 6):
            continue
        # A distinct second word or a third pitch should survive. The first
        # vowel must continue well into the slot where the second settles.
        path = f.voiced[:, i+1]
        carried = np.max(abs(f.voiced[:, i, -4:]-a.midi), axis=1) < .65
        carried &= np.max(abs(path[:, :3]-a.midi), axis=1) < .65
        carried &= np.max(abs(path[:, -3:]-b.midi), axis=1) < .65
        motion = np.diff(path, axis=1)*np.sign(b.midi-a.midi)
        carried &= (motion.min(axis=1) > -.55) & (motion.max(axis=1) < .75*abs(b.midi-a.midi))
        if not carried[MIX] or not np.any(carried[1:] & (abs(f.raw[1:, i+1]-b.midi) < .6)):
            continue
        a.end, a.reason = i+1, 'vowel-release'
        line.reserved.add(i)
        if b.start == i:
            del line.slots[i]
            b.start, b.reason = i+1, 'vowel-landing'
            line.slots[i+1] = b


def settled_landings(f, line, clock):
    """A consonant can lead the metrical vowel across a beat boundary.

    Require a single attack with a late pitch transition in *both* lead
    observations. Keep actual syncopations, breaths and linked notes. The
    attack, including its noisy approach, stays on the recording clock.
    """
    rows = {r['noteId']: r for r in clock}
    notes = line.ordered()
    for j, (a, b) in enumerate(zip(notes, notes[1:]), 1):
        if (a.reason not in ('', 'short-step') or b.reason or a.spoken or b.spoken or b.key not in rows
                or a.end != b.start or b.start % 2 != 1 or b.end % 1 or a.start % 1
                or b.end-b.start < 2 or not 2 <= abs(a.midi-b.midi) <= 7):
            continue
        i, end = int(b.start), int(b.end)
        if end >= len(f.t) or not line.reserved.isdisjoint(range(i, end+1)):
            continue
        row = rows[b.key]
        delay = (row['sourceStartSeconds']-f.t[i])/f.step
        if not row['sourceIds'] or not .2 < delay < .75:
            continue
        # The phase estimate of a whole phrase can pull a short passing
        # note forward. Both contours must still have the preceding pitch
        # in the first half, and the exact new pitch on both sides of i+1.
        if np.any(f.raw[:2, i+1]):
            continue
        body = f.voiced[:2, i]
        if end-i == 2:
            if (delay <= .5 or abs(f.raw[MIX, i]-b.midi) >= .55
                    or np.max(abs(body[:, :3]-a.midi)) >= .6 or np.max(abs(body[:, -3:]-b.midi)) >= .6
                    or np.max(abs(f.voiced[:2, i+1, :2]-b.midi)) >= .6):
                continue
        else:
            if (i % 4 != 3 or a.end-a.start < 2 or max(abs(f.raw[:2, i]-b.midi)) > .6
                    or min(f.activity[:2, i]) < 10 or min(f.curve[:2, i, 4]) < -4
                    or min(f.curve[:2, i, 4]-f.curve[:2, i+1, 4]) < 7):
                continue
            distance = abs(f.voiced[:2, i:i+4]-b.midi)
            if (not (abs(body-a.midi) < .75).any(axis=1).all()
                    or (distance[:, 0] < .65).mean(axis=1).max() > .38
                    or (distance[:, 1:] < .65).mean(axis=2).min() < .7):
                continue
        # Also restore a final subdivision only if it is actually sounding.
        if (end-i >= 3 and (j+1 == len(notes) or notes[j+1].start >= end+1)
                and row['sourceEndSeconds'] >= f.t[end]+f.step*.8 and not np.any(f.raw[:2, end])
                and np.mean(abs(f.voiced[:2, end]-b.midi) < .7, axis=1).min() > .65):
            b.end += 1
        del line.slots[i]
        a.end = b.start = i+1
        b.reason = 'vowel-landing'
        line.slots[b.start] = b


def repeated_endings(f, line, peers, costs):
    """Distinguish the end of a rapid run from an extra rearticulation.

    Compare independently decoded returns before changing any gate. A
    consonant needs local pitch support even when the other voice takes
    over the mixed contour. Never transfer a note from the other phrase.
    """
    endings = {}
    for n in line.ordered():
        i = int(n.start)
        if (i < 2 or i+2 >= len(f.t) or i != n.start or n.end != i+2 or n.reason or n.spoken
                or not line.reserved.isdisjoint(range(i-2, i+2))):
            continue
        run = [line.slots.get(j) for j in (i-2, i-1, i+2)]
        if (any(not m or m.spoken or m.reason == 'linked' for m in run) or run[2].midi == n.midi
                or any(m.end-m.start != 1 for m in run[:2]) or f.activity[MIX, i+2] < 9):
            continue
        tone = abs(f.voiced[:, i:i+2]-n.midi) < .65
        release = ((tone[:, 0].sum(axis=1) >= 4) & (tone[:, 1, -5:].sum(axis=1) == 0)
                   & (abs(f.raw[:, i]-n.midi) < .7) & (f.raw[:, i+1] == 0))
        if not release[MIX] or not release[1:].any():
            continue
        # A second consonant masked by another singer. Require the local
        # carrier to survive on at least one separated track, a fresh
        # mixed attack, and the same repeated syllable leading into it.
        carrier = (tone[1:].sum(axis=2).min(axis=1) >= 4) & (f.novel[1:, i+1] >= 5)
        turn = (carrier.any() and f.novel[MIX, i+1] >= 8 and f.activity[MIX, i+1] >= 6
                and f.curve[MIX, i+1, 1] >= 2 and all(m.midi == n.midi for m in run[:2])
                and np.count_nonzero(f.raw[:, i+1]) <= 1)
        quiet = (f.activity[MIX, i+1] < 7 and not np.any(f.raw[:, i+1])
                 and f.curve[MIX, i+1, 5] < f.curve[MIX, i, 5])
        if turn or quiet:
            endings[i] = (bool(turn), n.midi, run[2].midi)
    for i, gesture in endings.items():
        if not any(abs(j-i) >= 16 and cost < 6 and endings.get(j) == gesture
                   for j, cost in zip(peers[i], costs[i])):
            continue
        n = line.slots[i]
        n.end = i+1
        n.reason = 'vowel-release'
        if gesture[0]:
            line.put(i+1, n.midi, i+2, 'masked-attack')


def foreground(field, line):
    """Two independent observations of a lead, no backing pitch votes."""
    _centres(field, line, foreground_only=True)
    _rearticulate(field, line, foreground_only=True)
    _releases(field, line, foreground_only=True)


def refine(field, line):
    _one_attack(field, line)
    _centres(field, line)
    _rearticulate(field, line)
    _releases(field, line)
    bent_releases(field, line)
    notes = line.ordered()
    for n, next_word in zip(notes, notes[1:]):
        # Rounding the next onset must not leave a half-slot stutter gap.
        if (not n.spoken and not next_word.spoken and not n.reason and next_word.reason == 'attack'
                and n.end < next_word.start == n.start+1 and n.midi == next_word.midi):
            n.end = next_word.start
