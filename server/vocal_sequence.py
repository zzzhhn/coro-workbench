"""Articulation and pitch decisions for steady, syllabic, multi-voice recordings.

All decisions start from the current audio. A returning vowel can corroborate
an attack but must never be the only reason to insert one. Times here are
quarter-beat slots, not seconds. Conversion back to both clocks is atomic.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from itertools import groupby

import numpy as np

from . import vocal_articulation, vocal_inflection, vocal_motifs, vocal_patterns
from .vocal_grid import BACKING, LEAD, MIX


@dataclass
class Syllable:
    start: float
    end: float
    midi: int
    key: str
    spoken: bool = False
    reason: str = ''


class Line:
    def __init__(self, notes):
        self.slots = {4*n['start']: Syllable(4*n['start'], 4*(n['start']+n['duration']), n['midi'], n['id'],
                                             n.get('vocalDelivery') == 'spoken') for n in notes}
        self.reserved = set()
        self.opening = []
        self.returns = {}
        self.joined = {}
        self.fragments = {}
        self.linked = set()
        # A legato figure is one protected interval, including intermediate
        # notes and any small gap between them. Other phrases can still move.
        index = {n['id']: i for i, n in enumerate(notes)}
        through = -1
        for i, n in enumerate(notes):
            for field in ('tieTo', 'slurTo'):
                if n.get(field):
                    j = index.get(n[field], -1)
                    if j <= i:
                        raise ValueError('Missing or stale vocal connection')
                    through = max(j, through)
            if i <= through:
                self.linked.add(n['id'])
                slot = self.slots[4*n['start']]
                slot.reason = 'linked'
                stop = 4*notes[i+1]['start'] if i < through else slot.end
                self.reserved.update(range(int(slot.start), int(np.ceil(stop))))

    def put(self, start, pitch, end, reason, *, key=None, spoken=False):
        current = self.slots.get(start)
        if key in self.linked or (current and current.key in self.linked):
            raise ValueError('Cannot replace a linked syllable')
        key = key or (current.key if current else f'vowel-{int(start)}')
        self.slots[start] = Syllable(start, end, int(pitch), key, spoken, reason)

    def ordered(self):
        notes = sorted(self.slots.values(), key=lambda n: n.start)
        for a, b in zip(notes, notes[1:]):
            a.end = min(a.end, b.start)
        return notes


def _phrases(f, line):
    notes = line.ordered()
    count = vocal_patterns.opening_length(f, notes)
    if any(n.key in line.linked for n in notes[:count]):
        count = 0
    line.opening = [line.slots.pop(n.start) for n in notes[:count]]
    groups = vocal_patterns.cadences(f)
    for group in groups:
        a, b, k, p = group.first, group.last, group.landing, group.pitch
        # Never write over a distinct insert, an existing spoken entry or
        # the beginning of the following measured figure.
        end = min([group.release] + [g.first for g in groups if g.landing > k])
        held = [n.end for i, n in line.slots.items() if k <= i < end and abs(n.midi-p) in (0, 12)
                and n.end-k >= 6]
        if held:
            end = min(end, max(held))
        if (end-k < 6 or a < notes[count].start or not line.reserved.isdisjoint(range(a, int(end)))
                or any(n.spoken or x % 1 for x, n in line.slots.items()
                                                      if a <= x < end)):
            continue
        if not any(a <= x <= k and abs(n.midi-p) in (0, 12) for x, n in line.slots.items()):
            continue
        for x, n in sorted(line.slots.items()):
            if k < x < end and abs(n.midi-p) not in (0, 12):
                # A different line may still be singing during the sustain.
                # Only the stable, returning vowel can displace that ad lib.
                i = int(x)
                if abs(f.core[MIX, i]-p) > .8 and abs(f.core[BACKING, i]-p) > .8:
                    end = x
                    break
        if end-k < 6:
            continue
        attacks = vocal_patterns.word_attacks(f, group)
        if not attacks or any(a <= i <= b and i not in attacks for i in line.slots):
            continue
        old = line.slots.get(k)
        for x in list(line.slots):
            if a <= x < end and not (a <= x <= b or x == k):
                del line.slots[x]
        for i, following in zip(attacks, [*attacks[1:], k]):
            line.put(i, p, following, 'reattack')
        # The subsequent stereo check, not pitch height, decides foreground.
        line.put(k, old.midi if old and abs(old.midi-p) == 12 else p, end, 'sustain')
        line.reserved.update(range(a, int(end)))


def _align_runs(f, line, clock):
    """Resolve a consistent half-slot displacement for an entire burst."""
    time = {r['noteId']: r['sourceStartSeconds'] for r in clock}
    notes = line.ordered()
    for between, sequence in groupby(notes, key=lambda n: n.start % 1 != 0):
        run = list(sequence)
        if not between or len(run) < 3 or any(n.spoken or n.key in line.linked or n.key not in time for n in run):
            continue
        if any(b.start-a.start != 1 for a, b in zip(run, run[1:])):
            continue
        offsets = np.array([(time[n.key]-f.t[0])/f.step - n.start for n in run])
        shift = .5 * float(np.sign(np.median(offsets)))
        error = abs(offsets-shift)
        if not shift or error.max() > .43 or error.mean() > .31 or run[0].start+shift < 0:
            continue
        a, b = run[0].start, run[-1].end
        if (any(a+shift <= n.start <= run[-1].start+shift and n not in run for n in notes)
                or not line.reserved.isdisjoint(range(int(a), round(b)+1))
                or any(n.key in line.linked and n.end == a for n in notes)):
            continue
        for n in run:
            del line.slots[n.start]
        for n in run:
            i = int(n.start + shift)
            line.put(i, n.midi, max(i+1, b) if n is run[-1] else i+1, 'burst', key=n.key)
        prior = next((n for n in notes if n.end == a), None)
        if prior:
            prior.end = a+shift


def _delivery(f, line):
    """Follow an observed spoken run through short, unsettled syllables.

    The original pitch remains reversible. A stable sung landing inside speech
    stays pitched. A disagreement between stems alone never proves speech.
    """
    notes = line.ordered()
    marked = [n for n in notes if n.spoken]
    for n in notes:
        if n.spoken or n.key in line.linked or n.end-n.start > 2 or n.start % 1:
            continue
        i, j = int(n.start), round(n.end)
        close = [v for v in marked if abs(i-v.start) <= 9]
        nearby = [v for v in marked if abs(i-v.start) <= 14]
        if not ((len(close) >= 2 and len(nearby) >= 3) or (close and len(nearby) >= 4)):
            continue
        if i > close[-1].start+5 or not any(v.start < i for v in nearby):
            continue
        voiced = f.voiced[LEAD, i:j].ravel()
        voiced = voiced[voiced > 0]
        if len(voiced) < 2:
            continue
        landed = np.count_nonzero(abs(voiced-n.midi) < .56)
        if landed >= max(10, .7*len(voiced)) and np.ptp(voiced) < 2.5:
            continue
        line.put(i, n.midi, n.end, 'spoken-run', spoken=True)


def _steps(f, line):
    notes = line.ordered()
    for index, n in enumerate(notes):
        i, m = int(n.start), n.midi
        if (n.start != i or i+1 >= len(f.t) or n.spoken or n.reason or not 2 <= n.end-i <= 4
                or i+1 in line.reserved or i+1 in line.slots):
            continue
        if any(x.spoken for x in notes[max(index-2, 0):index+3]):
            continue
        # A rising approach can hide the first of two short plateaux. Require
        # a rapid phrase, local voicing on both sides and a timbre change.
        x, y = f.core[MIX, i:i+2]
        a, b = round(x), round(y)
        if not 0 < b-a <= 4 or b != m:
            continue
        first = np.sum(abs(f.voiced[MIX, i]-a) < .52)
        second = np.sum(abs(f.voiced[MIX, i+1]-b) < .6)
        if first < 3 or second < 2 or sum(i-6 <= k <= i+6 for k in line.slots) < 6:
            continue
        contrast, rise = f.novel[MIX, i+1], f.activity[MIX, i+1]
        witness = (abs(f.raw[:, i]-a) < .68).any() or (abs(f.raw[:, i+1]-b) < .68).any()
        if not witness and not (first >= 4 and second >= 3 and (contrast >= 8 or rise >= 8)
                                or (first >= 9 and second >= 5 and (contrast >= 9 or rise >= 5))):
            continue
        if n.end-i > 3 and f.raw[MIX, i] and abs(f.raw[MIX, i]-a) >= .6:
            continue
        if b-a == 1 and contrast < 10:
            if min(first, second) < 8 or abs(x-y) < .65:
                continue
            if rise < 6:
                # Two narrow, sustained pitch centres can survive a very
                # soft reattack. An ordinary scoop crosses both centres
                # but does not stay on each of them on both clocks.
                at_pitch = abs(f.voiced[:2, i:i+2]-np.array([a, b])[:, None]) < .35
                if (not witness or np.min(at_pitch.mean(axis=2)) < .75
                        or min(f.activity[:2, i+1]) < 4 or min(f.novel[:2, i+1]) < 5
                        or abs(f.peak[MIX, i+1]-f.peak[LEAD, i+1]) > .035):
                    continue
        if not witness and ((rise < 4.5 and contrast < 8) or (abs(x-a) > .45 and contrast < 10)):
            continue
        if abs(x-a) > .45 and np.max(abs(f.core[:, i]-x)) < .5:
            continue
        line.put(i, a, i+1, 'short-step')
        line.put(i+1, b, n.end, 'short-step')


def _crossings(f, line):
    """Resolve only where the mixed and partner contours agree with an attack."""
    for n in line.ordered():
        if n.spoken or n.reason:
            continue
        i, p = int(n.start), n.midi
        if n.start != i:
            choices = [j for j in (i, i+1) if j < len(f.t) and j not in line.slots and j not in line.reserved and
                       ((abs(f.raw[:2, j]-p) < .75).all() or (abs(f.raw[MIX, j]-p) < .55 and
                        np.sum(abs(f.voiced[MIX, j]-p) < .54) >= 4))]
            if len(choices) == 1 and not any(k != n.start and abs(k-choices[0]) < 1 for k in line.slots):
                j = choices[0]
                del line.slots[n.start]
                line.put(j, p, max(j+1, n.end), 'attack', key=n.key)
            continue
        a, c, b = (round(h) for h in f.core[:, i])
        if (n.end-i > 4 or not 38 <= b <= 84 or p == b or abs(f.raw[BACKING, i]-b) >= .6
                or (a != b and (a or f.raw[LEAD, i])) or round(f.raw[MIX, i]) == p == round(f.raw[LEAD, i])):
            continue
        # The mixed contour can lock to the louder backing singer. A
        # separately attacked, sustained vowel at the original pitch on
        # the lead stem is stronger evidence than that correlated vote.
        if (abs(f.raw[LEAD, i]-p) < .65 and abs(f.core[LEAD, i]-p) < .65
                and np.mean(abs(f.voiced[LEAD, i]-p) < .65) >= .55):
            continue
        length = np.sum(abs(f.voiced[MIX, i]-b) < .54)
        if ((c and c != b) or length >= 7) and (length >= 3 or f.activity[MIX, i] > 10):
            line.put(i, b, n.end, 'crossing')


def _missing(f, line, peers, costs):
    """Look inside compressed short gates and internal holes, once only.

    A decoded backing line is a witness, never a replacement score. No onset
    inferred here can corroborate another hole in the same pass.
    """
    notes = line.ordered()
    starts = dict(line.slots)
    index = 0
    for i in range(int(notes[0].start)+1, int(notes[-1].start)):
        while index+1 < len(notes) and notes[index+1].start < i:
            index += 1
        previous = notes[index]
        if (i in line.reserved or i-previous.start < 1 or notes[index+1].start-i < 1):
            continue
        near = [n for n in notes[max(0,index-9):index+10] if abs(n.start-i) < 7]
        if any(n.spoken for n in near):
            continue
        gap = previous.end <= i
        if not gap and (previous.end-i > 3 or previous.start < i-3 or len(near) < 6):
            continue
        votes = Counter(round(v) for v in f.raw[:, i] if v > 0)
        p = round(f.core[MIX, i]) or round(f.core[BACKING, i])
        if votes and (not p or (f.raw[MIX, i] and round(f.raw[MIX, i]) == round(f.raw[BACKING, i]))):
            p = votes.most_common(1)[0][0]
        witness = next((starts[j] for j, error in zip(peers[i], costs[i])
                        if error <= 5.8 and j in starts and not starts[j].spoken), None)
        # Even with an exact repeat, a pitch must be present locally.
        if not 38 <= p <= 84:
            continue
        onset, change = f.activity[MIX, i], f.novel[MIX, i]
        mixed = abs(f.core[MIX, i]-p) < .7
        partner = round(f.core[BACKING, i]) == p
        echo = witness and witness.midi == p and (change >= 5 or onset >= 6)
        if not echo:
            if not (votes[p] and mixed and (gap or (votes[p] >= 2 and (onset >= 8 or change >= 9)))):
                continue
            if previous.midi == p and i-1 in starts or i+1 in starts and starts[i+1].midi == p and onset < 10:
                continue
            if gap and votes[p] == 1 and (not (partner or round(f.core[LEAD, i]) == p) or (onset < 7 and change < 6)):
                continue
        else:
            if not (votes[p] or (mixed or partner) and (gap or change >= 9 and
                    (onset >= 5 or f.activity[BACKING, i] >= 7))):
                continue
            if not gap and not (onset >= 8 or change >= 8):
                continue
            if not votes[p] and not gap and i+1 in starts and starts[i+1].midi == p and change < 9:
                continue
        length = witness.end-witness.start if echo else 1
        stop = min(i+max(1, min(length, 2)), notes[index+1].start) if gap else previous.end
        line.put(i, p, max(i+1, stop), 'return' if echo else 'attack')
    line.ordered()


def _connected(f, line):
    """Reject duplicate attacks on the same continuous vowel."""
    prior = None
    for n in line.ordered():
        i = int(n.start)
        if (prior and prior.key not in line.linked and prior.end == n.start == i and not n.reason
                and not prior.spoken and not n.spoken
                and abs(n.midi-prior.midi) <= 1 and i >= 1):
            onset, change, dip = f.activity[MIX, i], f.novel[MIX, i], f.curve[MIX, i, 1]
            matching = np.sum(abs(f.voiced[MIX, i]-n.midi) < .6)
            same = n.midi == prior.midi
            duplicate = same and ((change < 4.5 and onset < 6) or (onset < 2 and dip < .5 and matching < 8))
            # A single decoder may retrigger near the end of one long,
            # steady vowel. Require continuity on the two lead contours
            # and no release, pitch restart or independent attack.
            if (same and not prior.reason and prior.end-prior.start >= 2 and n.end-i == 1
                    and not np.any(f.raw[1:, i]) and max(f.activity[:2, i]) < 3
                    and max(f.curve[:2, i, 1]) < 1
                    and np.mean(abs(f.voiced[:2, i-1:i+1]-n.midi) < .6, axis=2).min() > .7):
                duplicate = True
                line.joined[prior.key] = n.key
            drift = (not same and not matching and onset < 7 and change < 7
                     and (np.mean(abs(f.voiced[MIX, i]-prior.midi) < .64) > .6
                          or abs(f.core[BACKING, i]-prior.midi) < .6))
            if duplicate or drift:
                prior.end = n.end
                del line.slots[n.start]
                continue
        prior = n


def _confirmed_steps(f, line, peers, costs):
    # A repeated turn may be partly masked this time. The local pitch must
    # still change in the same direction as the audible articulation.
    old = dict(line.slots)
    for n in line.ordered():
        i = int(n.start)
        if n.start != i or i+1 >= len(f.t) or n.reason or n.spoken or n.end-i < 2:
            continue
        x, y = f.core[MIX, i:i+2]
        if not x or not y or abs(y-n.midi) > .8 or abs(x-n.midi) < 1.2:
            continue
        for j, error in zip(peers[i], costs[i]):
            if error > 6.4 or j not in old or j+1 not in old:
                continue
            first, second = old[j], old[j+1]
            if first.spoken or second.spoken or second.midi != n.midi or abs(first.midi-x) > .6:
                continue
            if f.novel[MIX, i+1] >= 7 and np.sum(abs(f.voiced[MIX, i]-first.midi) < .6) >= 3:
                line.put(i, first.midi, i+1, 'repeated-step')
                line.put(i+1, n.midi, n.end, 'repeated-step')
                break


def _same_note(f, line):
    # Two distinct vowel changes in a run of eighths. Do not turn a steadily
    # swelling or tremulous vowel into an arbitrary series of sixteenths.
    for note in line.ordered():
        i, p = int(note.start), note.midi
        if note.start != i or i+4 >= len(f.t):
            continue
        local = [n for k, n in line.slots.items() if i <= k <= i+4]
        if (len(local) != 3 or not all(k in line.slots for k in (i+2, i+4))
                or any(n.midi != p or n.spoken or n.reason for n in local)
                or note.end != i+2 or line.slots[i+2].end != i+4):
            continue
        gaps = np.array([i+1, i+3])
        supports = np.mean(abs(f.voiced[:, gaps]-p) < .64, axis=2)
        if (min(f.novel[MIX, gaps]) < 8 or max(f.activity[MIX, gaps]) < 6
                or min(f.curve[MIX, gaps, 5]) < -10 or not ((supports[MIX] > .23) | (supports[BACKING] > .38)).all()):
            continue
        if (np.any(abs(f.raw[:, gaps]-p) < .6)
                or (np.max(f.activity[LEAD, gaps]) > 7 and np.mean(f.novel[LEAD, gaps]) > 8)):
            for x in gaps:
                line.put(int(x), p, int(x+1), 'repeated-word')


def _answer(f, line, peers, costs):
    # An earlier rhythmic cell may recur with a different ending. Check its
    # sung pitch and separate attacks again. Never carry over the ending.
    old = dict(line.slots)
    for i in range(int(min(old)), int(max(old))):
        if i in old or i in line.reserved or f.t[i] < 0 or f.activity[MIX, i] < 3:
            continue
        cues = [old[j].midi for j, error in zip(peers[i], costs[i])
                if error < 6.8 and j in old and old[j].reason == 'reattack']
        if not cues:
            continue
        p = cues[0]
        if abs(f.core[MIX, i]-p) > .65 or not np.any(abs(f.core[1:, i]-p) < .65):
            continue
        if f.novel[MIX, i] < 5 or (max(f.activity[:2, i]) < 8 and len(cues) < 2):
            continue
        if (not any(abs(i-k) < 1 for k in old)
                and sum(n.midi == p and not n.spoken and abs(i-k) <= 5 for k, n in old.items()) >= 2):
            line.put(i, p, i+1, 'response')


def _confirm_returns(field, line, peers, costs, recovered):
    """A fresh attack in the same recurring phrase can move between stems.

    Require three time-aligned identities from the previous, independent
    foreground decision. Never let two newly inferred notes certify each other.
    """
    if not recovered:
        return
    for i, n in line.slots.items():
        if (n.key in recovered or i % 1 or n.spoken or not (n.reason in ('return', 'reattack', 'sustain')
                or any(abs(i-k) <= 4 and t.key in recovered for k, t in line.slots.items()))):
            continue
        i = int(i)
        if not any(abs(field.core[MIX, j]-n.midi) < .75 for j in range(i, min(int(n.end)+1, i+2, len(peers)))):
            continue
        for other, error in zip(peers[i], costs[i]):
            if other < 0 or abs(other-i) < 16 or error > 5.8:
                continue
            witnesses = {}
            for delta in range(-6, 7):
                local, peer = line.slots.get(i+delta), line.slots.get(other+delta)
                if (local and peer and peer.key in recovered and not local.spoken and not peer.spoken
                        and local.midi == peer.midi):
                    witnesses[delta] = peer.key
            if 0 not in witnesses or len(witnesses) < 3:
                continue
            pitches = {line.slots[i+d].midi for d in witnesses}
            if len(pitches) == 1 and not (i in line.reserved and int(other) in line.reserved):
                continue
            line.returns[n.key] = dict(peers=list(witnesses.values()), distance=round(float(error), 3))
            break


def propose(field, notes, clock, check, *, recovered=frozenset(), foreground_only=False):
    line = Line(notes)
    if foreground_only:
        check()
        vocal_articulation.reopen_attacks(field, line, clock, recovered)
        vocal_articulation.foreground(field, line)
        vocal_articulation.settled_landings(field, line, clock)
        return line
    _phrases(field, line)
    _align_runs(field, line, clock)
    _delivery(field, line)
    vocal_articulation.percussive_words(field, line)
    vocal_articulation.spoken_returns(field, line, clock)
    vocal_articulation.spoken_pickups(field, line, clock)
    vocal_articulation.reopen_attacks(field, line, clock, recovered)
    vocal_articulation.delayed_glides(field, line)
    _steps(field, line)
    _crossings(field, line)
    peers, costs = vocal_patterns.neighbours(field, check)
    _missing(field, line, peers, costs)
    _connected(field, line)
    _confirmed_steps(field, line, peers, costs)
    _same_note(field, line)
    _answer(field, line, peers, costs)
    vocal_articulation.refine(field, line)
    vocal_articulation.close_phrases(field, line, clock)
    _confirm_returns(field, line, peers, costs, recovered)
    vocal_articulation.settled_landings(field, line, clock)
    vocal_articulation.repeated_endings(field, line, peers, costs)
    vocal_inflection.boundaries(field, line, clock, recovered)
    vocal_motifs.resolve(field, line, peers, costs)
    return line
