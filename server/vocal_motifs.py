"""Resolve short consonant-heavy turns from the current performance only."""
from __future__ import annotations

from collections import Counter

import numpy as np

from .vocal_grid import BACKING, LEAD, MIX


def _accent(f, i, pitch, other, peers):
    # On the way into another note a singer may have already left the
    # attacked pitch by the midpoint. Compare corresponding returns and
    # require both pitch contours at the front of the *current* syllable.
    voices = f.voiced[:2, i]
    if (abs(other-pitch) != 1 or np.min((voices[:, :4] > 0).sum(axis=1)) < 2
            or np.max([abs(x[x > 0][0]-other) for x in voices]) > .55 or np.min(f.activity[:2, i]) < 7):
        return False
    if sum(n.midi == other for n in peers) < 2:
        return False
    return (np.max(abs(f.raw[:2, i]-other)) < 1
            and np.min(np.sum(abs(voices-other) < .55, axis=1)) >= 2)


def _weak_neighbour(f, i, left, n, right, counts):
    """Regular repeated syllables interrupted by an under-voiced scoop."""
    if not counts or counts[n.midi] > 2:
        return
    # Only strong local centres, not global scale quantization. Preserve
    # stable chromatic tones, including very short ones.
    choices = [m for m, k in counts.items() if abs(m-n.midi) == 1 and k >= 4]
    if len(choices) != 1:
        return
    p = choices[0]
    voices = f.voiced[:, i]
    body = voices[MIX, voices[MIX] > 0]
    if (not len(body) or min(abs(body-p)) > 1.1 or min(f.activity[:2, i]) < 5
            or max(abs(f.core[:2, i]-p)) > 1.4 and p not in (left.midi, right.midi)):
        return
    if (len(body) <= voices.shape[1]*.4 and n.end == i+1 and max(abs(body-p)) < 1.5
            and (p in (left.midi, right.midi) or left.midi == right.midi and counts[left.midi] >= 4)):
        return p
    if (p == left.midi == right.midi and counts[p] >= 6 and len(body) < voices.shape[1]*.65
            and abs(body[0]-p) < .5 and abs(body[-1]-body[0]) > .65
            and len(body) >= 3 and np.max(abs(voices[BACKING, :2]-body[:2])) < .4):
        return p


def _run_pitch(f, i, a, n, b, counts):
    # A decoder following the next strong vowel can name a consonant
    # with no pitch of its own. A second singer must not be overwritten.
    m = a.midi
    if (a.end != i or n.end != i+1 or b.midi == m or abs(m-n.midi) > 5 or m == n.midi
            or abs(m-b.midi) > 3 or min(f.activity[:2, i]) < 7
            or max(abs(f.core[:2, i-1]-m)) > .75 or abs(f.core[MIX, i+1]-b.midi) > 1):
        return
    if (not np.any(f.voiced[:2, i]) and abs(n.midi-m) == 1 and min(f.activity[:2, i]) >= 10
            and abs(f.raw[LEAD, i]-m) < .25 and abs(f.raw[MIX, i]-n.midi) < .25
            and abs(f.core[BACKING, i]-b.midi) < .5 and counts[m] >= 2):
        return m
    if counts[m] < 4 or counts[b.midi] < 4:
        return
    x = f.voiced[:2, i]
    if (np.max(np.sum(x > 0, axis=1)) < .35*x.shape[1] and counts[n.midi] <= 2
            and a.end-a.start == 1 and f.novel[MIX, i] >= 5
            and (abs(f.core[MIX, i]-m) < abs(f.core[MIX, i]-b.midi) or not f.core[MIX, i])):
        return m
    if (np.mean(abs(x[LEAD]-m) < .5) > .55 and np.mean(x[MIX] > 0) < .45
            and f.raw[LEAD, i] == 0):
        return m


def _fall(f, i, n, following):
    """A continuous fall into silence has no new pitch at the breath."""
    if n.end != i+1 or following.start < i+2 or i+1 >= len(f.t):
        return
    x = f.voiced[:2, i]
    width = x.shape[1] // 2
    if (width < 4 or np.any(x[:, :width+1] <= 0) or np.any(f.voiced[:2, i+1] > 0)
            or np.min(f.novel[:2, i]) < 6 or np.min(f.raw[:2, i]) <= 0):
        return
    p = round(np.median(x[:, :width+1]))
    # Require a single unbroken release in both views and no second
    # articulation. A stationary grace note or stepped ending is different.
    if not 1 <= p - n.midi <= 2 or np.max(abs(x[0, :width]-x[1, :width])) > .35:
        return
    for trace in x:
        u = trace[trace > 0]
        if (len(u) < 8 or u[0]-u[-1] < 3 or np.max(np.diff(u)) > -.08
                or np.min(np.diff(u)) < -1.2 or u[-1] > n.midi):
            return
    return p


def _launch(f, i, a, n, b):
    """A clear held pitch before a one-semitone scoop on two vocal clocks."""
    if (n.end != i+2 or i+1 >= len(f.t) or a.midi != b.midi or b.start != n.end
            or n.reason or f.activity[MIX, i] < 7):
        return
    for side in (LEAD, BACKING):
        x = f.voiced[[MIX, side], i]
        both = np.all(x > 0, axis=0)
        if both.mean() < .85 or not both[-1]:
            continue
        x = x[:, both]
        m = round(f.core[MIX, i])
        if (abs(m-n.midi) != 1 or not m or x.shape[1] < 8 or np.min(x) <= 0
                or np.max(abs(x[0]-x[1])) > .35 or np.max(abs(x[:, :x.shape[1]//2]-m)) > .28
                or np.max(abs(f.raw[[MIX, side], i]-n.midi)) > .4
                or np.min(np.diff(x, axis=1)*(n.midi-m)) < -.2):
            continue
        if np.max(abs(x[:, -1]-n.midi)) < .3:
            return m


def resolve(f, line, peers, costs):
    """Revisit at most one eighth; retain the original identity and both clocks."""
    notes = line.ordered()
    corrections = []
    for j, (a, n, b) in enumerate(zip(notes, notes[1:], notes[2:]), start=1):
        i = int(n.start)
        if (n.start != i or n.end-i not in (1, 2) or i < 1 or b.start >= len(f.t)
                or i-1 > a.end or a.end > i or n.spoken or a.spoken or b.spoken
                or n.reason not in ('', 'return', 'following-word') or n.key in line.fragments
                or n.key in line.joined or not line.reserved.isdisjoint(range(i, int(n.end)))):
            continue
        if b.start != n.end:
            tail = _fall(f, i, n, b)
            if tail:
                corrections.append((n, tail))
            continue
        if np.max(abs(f.raw[:2, i]-n.midi)) < .25 and np.max(abs(f.core[:2, i]-n.midi)) < .25:
            continue  # Both decoders and both contours heard a chromatic neighbour.
        local = [q for q in notes[max(0, j-16):j+17] if abs(q.start-i) <= 16 and q is not n and not q.spoken]
        counts = Counter(q.midi for q in local)
        other = (_run_pitch(f, i, a, n, b, counts) or _weak_neighbour(f, i, a, n, b, counts)
                 or _launch(f, i, a, n, b))
        if not other and n.end-i == 1:
            # Compare a dense two-sided figure, ignoring this slot. There
            # must be separate performances, not duplicate neighbour IDs.
            matches = {}
            for k, cost in zip(peers[i], costs[i]):
                peer = line.slots.get(k)
                if not peer or abs(k-i) < 8 or cost > 8.5 or peer.spoken or peer.end != k+1:
                    continue
                same = 0
                for q in local:
                    partner = line.slots.get(q.start+k-i)
                    if abs(q.start-i) <= 7 and partner and not partner.spoken and partner.midi == q.midi:
                        same += 1
                if same >= 6:
                    matches[k] = peer
            other = next((p for p in (n.midi-1, n.midi+1) if _accent(f, i, n.midi, p, matches.values())), None)
        if other:
            corrections.append((n, other))
    # A correction must never become a vote for a second correction.
    for n, other in corrections:
        if 38 <= other <= 84:
            n.midi, n.reason = other, 'short-vowel-context'
