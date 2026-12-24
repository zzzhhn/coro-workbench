"""Locate returning vocal figures by sound, without a song index or a guide score."""
from __future__ import annotations

from dataclasses import dataclass
import numpy as np
from scipy.ndimage import uniform_filter1d

from .vocal_grid import BACKING, LEAD, MIX


def exposed_loop(field, stop):
    """An active repeating texture without a reliable tune, not a synth label.

    Use the three clocks before the first sung cue. Neither a missing lead
    stem nor a metrical pulse alone means we may compose over this space.
    """
    last = int(stop)
    if last < 32 or last > min(len(field.t), 16 * 20) or last != stop:
        return None
    live = (field.curve[MIX, :last, 5] > -18) & (field.curve[BACKING, :last, 5] > -18)
    hits = np.flatnonzero(live & (field.activity[BACKING, :last] >= 7) & (field.novel[BACKING, :last] >= 4))
    if len(hits) < 6:
        return None
    first = int(hits[0])
    if first % 16 or last-first < 30 or np.mean(live[first:]) < .45:
        return None
    region = slice(first, last)
    lead = np.mean(field.voiced[LEAD, region] > 0)
    mix = np.mean(field.voiced[MIX, region] > 0)
    bed = np.mean(field.voiced[BACKING, region] > 0)
    # Veto a single real sung phrase, even when surrounded by empty bars.
    line = field.voiced[LEAD, region]
    held = np.convolve(np.mean(line > 0, axis=1), np.ones(4)/4, mode='valid')
    if lead > .15 or max(mix, bed) > .55 or held.max() > .58:
        return None
    colour = field.vowel[BACKING, region]
    contrast = np.median(np.linalg.norm(colour[2:]-colour[:-2], axis=1))
    repeat = np.median(np.linalg.norm(colour[16:]-colour[:-16], axis=1))
    if not 0 <= repeat < min(4., .65*contrast):
        return None
    phases = np.bincount(hits % 4, minlength=4)
    phase = int(np.argmax(phases))
    anchors = hits[hits % 4 == phase]
    if len(anchors)*4 < .65*(last-first) or np.mean(np.diff(anchors) == 4) < .6:
        return None
    return dict(start=first/4, end=last/4, attacks=[int(k)/4 for k in anchors],
                leadShare=round(float(lead), 4), pitchedShare=round(float(max(mix, bed)), 4),
                repeatDistance=round(float(repeat), 3), contrast=round(float(contrast), 3))


def neighbours(field, check):
    """Closest occurrences of each two-beat sound, on like subdivisions.

    Search only within this performance. The mixed voice must agree even when
    another part is cleaner on one branch. Store three witnesses per position,
    never an N x N matrix. Singing roughly the same pitch is insufficient.
    """
    count = len(field.t)
    slots = np.arange(count)
    cost = np.full((count, 3), np.inf)
    peers = np.full((count, 3), -1, int)
    timbre = field.vowel[[MIX, BACKING]]
    for lag in range(8, count-9, 8):
        check()
        delta = np.linalg.norm(timbre[:, :-lag] - timbre[:, lag:], axis=2)
        mix, partner = uniform_filter1d(delta, 9, axis=1, mode='constant', cval=18.)
        error = .55 * mix + .45 * np.minimum(mix, partner)
        for region, candidate in ((slice(None, -lag), slots[lag:]), (slice(lag, None), slots[:-lag])):
            score = error
            for rank in range(3):
                current = cost[region, rank]
                better = score < current
                score, cost[region, rank] = np.maximum(score, current), np.minimum(score, current)
                other = peers[region, rank]
                candidate, peers[region, rank] = np.where(better, other, candidate), np.where(better, candidate, other)
    return peers, cost


def opening_length(field, line):
    """An isolated ostinato in its own register can accompany the entrance.

    Keep every event in a separate part. A high introduction by itself, even
    one far outside the eventual solo range, cannot establish this role.
    """
    count = next((i for i in range(1, len(line)) if line[i].start - line[i-1].end >= 10), 0)
    if count < 8 or len(line) - count < 48:
        return 0
    opening, rest = line[:count], line[count:]
    if any(n.spoken for n in opening):
        return 0
    pitches = [n.midi for n in rest if not n.spoken]
    if len(pitches) < 32 or abs(np.median([n.midi for n in opening]) - np.median(pitches)) < 9:
        return 0
    a, b = round(opening[0].start), round(opening[-1].end)
    for lag in range(16, (b-a+5)//2+1, 16):
        if a+2*lag > len(field.t):
            break
        phrase = [n for n in opening if n.start < a+lag]
        # Test coverage of the *whole* opening. A short repeated pickup
        # cannot take an unrelated solo that follows it out of the melody.
        repeats = sum(any(abs(abs(other.start - n.start) - lag) <= 1 and abs(other.midi - n.midi) <= 1
                          for other in opening) for n in opening)
        x, y = field.vowel[MIX, a:b-lag], field.vowel[MIX, a+lag:b]
        if (len({n.midi for n in phrase}) >= 3 and repeats >= max(8, len(opening) * 2 / 3)
                and len(x) == len(y) and np.median(np.linalg.norm(x-y, axis=1)) < 8):
            return count
    return 0


def opening_pulses(field, opening, first_word):
    """Find a recurring vocal chop underneath a contrasting opening line.

    Learn its colour and accent from the exposed pickup, before the two
    overlap. A periodic drum, a fixed note or a beat grid alone cannot
    establish a new syllable. Only return rhythm cues, never lyric or pitch.
    """
    start, stop = int(opening[0].start), int(first_word)
    edge = field.activity[BACKING]
    if start < 32 or stop - start < 16 or stop - start > 16 * 32 or stop > len(edge):
        return []
    shape = field.vowel[BACKING]
    attacks = ((edge >= 7) & (field.novel[BACKING] >= 4) & (field.curve[BACKING, :, 5] > -12))
    exposed = np.arange(max(0, start-8*16), start)
    heard = exposed[attacks[exposed] & (field.raw[MIX, exposed] > 0) & (field.raw[BACKING, exposed] > 0)]
    phases = sorted((heard[heard % 4 == i] for i in range(4)), key=len, reverse=True)
    guide = phases[0]
    if (len(guide) < 8 or len(guide) < 2 * len(phases[1]) or start - guide[-1] > 8
            or np.mean(np.diff(guide) == 4) < .7):
        return []
    # Reject a sung ostinato with a steady target on most attacks.
    pitches = field.raw[BACKING, guide, None]
    fixed = np.mean(abs(field.voiced[BACKING, guide] - pitches) < .55, axis=1)
    if np.mean(fixed >= .6) > .5:
        return []
    colour = np.median(shape[guide], axis=0)
    distances = np.linalg.norm(shape - colour, axis=1)
    if np.percentile(distances[guide], 75) > 5:
        return []
    weights = {k: np.median(edge[guide[guide % 16 == k]]) for k in set(guide % 16)}
    result = []
    last = start
    for i in range(start+1, min(stop, len(edge)-1)):
        if i-last > 12:
            break
        if i % 16 not in weights or not attacks[i] or distances[i] > 7:
            continue
        if distances[i] >= min(distances[i-1], distances[i+1]):
            continue
        ms = round(float(field.peak[BACKING, i]) * 1000)
        result.append(dict(start=i/4, sourceStartMs=ms, accent=bool(weights[i % 16] >= np.median(edge[guide])),
                           distance=round(float(distances[i]), 3)))
        last = i
    return result if len(result) >= 6 and result[-1]['start']-result[0]['start'] >= 4 else []


@dataclass(frozen=True)
class Cadence:
    first: int
    last: int
    landing: int
    release: int
    pitch: int


def _sustains(field):
    """Find the transition from a bright consonant to a steady vowel."""
    for j in range(16, len(field.t)-8):
        for branch in (MIX, BACKING):
            edge = field.curve[branch, j]
            if edge[0] < 10 or edge[4] < -4 or field.curve[branch, j+1, 4] > edge[4]-7:
                continue
            p = round(field.core[MIX, j+1])
            if p < 32 or not np.any(abs(field.raw[:, j]-p) < .8):
                continue
            if not np.any(abs(field.core[1:, j+1:j+6]-p) < .6):
                continue
            steady = abs(field.core[MIX, j+1:j+8]-p) < .64
            if steady.sum() < 5 or np.median(field.novel[MIX, j+2:j+8]) > 6.5:
                continue
            # A strong consonant often anticipates the metrical vowel. Its
            # measured time remains available separately from this score slot.
            k = j + 1
            if k % 4 and field.lag[MIX, j] < field.shift + .25 * field.step:
                k -= 1
            yield k, p
            break


def _repetitions(field, k, pitch, end, support):
    active = (support[MIX] > .20) | (support[BACKING] > .24)
    strikes = abs(field.raw - pitch) < .85
    mark = strikes[MIX] | strikes[BACKING]
    loud = np.maximum(field.activity[MIX], field.activity[BACKING])
    if any(mark[i] and field.activity[BACKING, i] > 10 for i in range(k+1, k+4)):
        return None
    ends = [i for i in range(k-8, k-2) if mark[i] and (active[i] or active[i+1])
            and (loud[i] > 8 or field.novel[MIX, i] > 8)]
    if not ends:
        return None
    first = last = ends[-1]
    # Walk back to the change of pitch, or the first bright consonant.
    for i in range(last-1, k-16, -1):
        if field.core[MIX, i] and abs(field.core[MIX, i]-pitch) > 1.5 and not mark[i]:
            break
        if first-i > 5:
            break
        if mark[i] and (active[i] or active[i+1]):
            first = i
        if (last-i >= 4 and active[i+1] and min(field.novel[BACKING, i:i+2]) >= 8
                and (loud[i] >= 8 or field.curve[BACKING, i, 4] >= -7)):
            first = i
            break
    if (not active[first-1] and not active[first] and active[first+1]
            and loud[first-1] > loud[first] and field.novel[BACKING, first-1] > 7):
        first -= 1
    return Cadence(first, last, k, end, pitch)


def _consistent(field, group, others, support):
    a, b, k, p = group.first, group.last, group.landing, group.pitch
    if b-a < 3 or np.mean(support[MIX, a:b+1]) < .18:
        return False
    # A cut, a rest or a completely masked vowel is never filled just to
    # complete the pattern. Neither drums nor an isolated backing part suffice.
    if not np.all(np.maximum(field.curve[MIX, a:b+1, 5], field.curve[BACKING, a:b+1, 5]) > -15):
        return False
    raw = (abs(field.raw[:, a:b+1] - p) < .85).any(axis=0)
    if raw.sum() < 2:
        return False
    for other in others:
        j = other.landing
        if j == k or other.pitch != p or abs(b-k - (other.last-j)) > 1:
            continue
        delta = field.vowel[BACKING, k-12:k-1] - field.vowel[BACKING, j-12:j-1]
        if np.mean(np.linalg.norm(delta, axis=1)) >= 6.4:
            continue
        echo = (abs(field.raw[:, other.first:other.last+1]-p) < .85).any(axis=0)
        # Require attacks on both subdivisions to distinguish straight eighths.
        if echo.sum() >= 4 and (raw[1::2].any() or echo[1::2].sum() >= 2):
            return True
    return False


def word_attacks(field, group):
    """Identify local syllables within a recurring figure, including an
    unvoiced consonant between two intact vowels. A similar phrase is not
    sufficient to rearticulate a held note or erase a sung variation.
    """
    a, b, p = group.first, group.last, group.pitch
    found = []
    for i in range(a, b+1):
        here = field.core[:, i]
        votes = abs(field.raw[:, i] - p) < .85
        support = np.mean(abs(field.voiced[:, i] - p) < .72, axis=1)
        # Two agreeing pitch contours on a different note outrank recurrence.
        mixed = here[MIX]
        if (mixed and abs(mixed - p) >= .85 and abs(abs(mixed-p)-12) >= .85
                and np.any(abs(here[1:]-mixed) < .55) and max(support) < .15
                and np.any(abs(field.raw[:, i]-mixed) < .55)):
            return []
        change = max(field.novel[MIX, i], field.novel[BACKING, i])
        attack = max(field.activity[MIX, i], field.activity[BACKING, i])
        if votes.any() or (max(support) >= .2 and (attack >= 5 or change >= 4)):
            found.append(i)
        elif (attack >= 9 and change >= 5 and field.activity[MIX, i] >= 5 and
              np.any(abs(field.core[[MIX, BACKING], i+1]-p) < .8)):
            found.append(i)
    return found if a in found and b in found and len(found) >= 3 else []


def cadences(field):
    candidates, support = [], {}
    for k, p in _sustains(field):
        if p not in support:
            support[p] = field.support(p)
        voice = support[p]
        active = (voice[MIX] > .16) | (voice[BACKING] > .3)
        end = k+4
        while end+1 < len(field.t) and (active[end] or active[end+1]):
            if field.novel[MIX, end] > 9 and field.activity[MIX, end] > 10:
                break
            end += 1
        if end-k < 8:
            continue
        group = _repetitions(field, k, p, end, voice)
        if group:
            if candidates and k-candidates[-1].landing < 6:
                candidates.pop()
            candidates.append(group)
    return [g for g in candidates if _consistent(field, g, candidates, support[g.pitch])]
