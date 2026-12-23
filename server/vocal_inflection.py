"""Look inside a single, independently timed vowel before writing its edges."""
from __future__ import annotations

import numpy as np

from .vocal_grid import MIX


def _accent(f, a, n, b, i):
    """A gate average can name the middle of a slide, a pitch never held."""
    m = n.midi
    if (a.spoken or b.spoken or a.end != i or n.end != b.start or n.end-i not in (1, 2)
            or max(abs(f.raw[:2, i]-m)) > .55 or min(f.activity[:2, i]) < 5):
        return
    x = f.voiced[:2, i]
    if x.shape[1] < 8 or np.max(abs(f.peak[:2, i]-f.t[i])) > .045:
        return
    if n.end-i == 2:
        # A fresh lower or upper neighbour on a repeated pitch. The old
        # pitch reappears in a quieter tail, without a second consonant.
        p = round(f.core[MIX, i])
        if (a.midi == m and abs(p-m) == 1 and (p-m)*(b.midi-p) > 0
                and min(np.mean(abs(x-p) < .55, axis=1)) >= .8
                and min(f.curve[:2, i, 5]-f.curve[:2, i+1, 5]) >= 3
                and max(f.activity[:2, i+1]) < 4 and not f.raw[:2, i+1].any()
                and max(np.mean(abs(f.voiced[:2, i+1]-m) < .55, axis=1)) < .65):
            return p
        return
    p = round(np.median(x[:, :4]))
    direction = m-p
    if (abs(direction) != 1 or np.max(abs(x[:, :4]-p)) > .55 or np.min(x) <= 0
            or np.min(np.diff(x, axis=1)*direction) < -.25 or np.max(abs(x[0]-x[1])) > .45
            or np.max(abs(f.core[:2, i+1]-b.midi)) > .65 or not 0 < direction*(b.midi-m) <= 4):
        return
    # A turn returning to the previous pitch, or a passing slide whose
    # two decoders are both on the boundary towards the initial pitch.
    if (a.midi == m+direction and np.max(abs(x[:, -4:]-a.midi)) <= .4
            and max(np.sum(abs(x-m) <= .45, axis=1)) <= 4):
        return p
    if (a.midi == p-direction and min((m-f.raw[:2, i])*direction) >= .35
            and min(f.novel[:2, i]) >= 8 and np.max(abs(x[:, -3:]-m)) <= .55):
        return p


def _tail(f, a, n, b, i, row):
    """Check a repeated word's release against the drop in vowel energy.

    The pitch detector can lose a falling vowel early; a note decoder can
    instead follow its noisy consonant until the next word. Only revisit a
    single subdivision, with a coincident attack and release on two tracks.
    """
    k = int(b.start)
    if (a.spoken or a.midi != n.midi or b.midi == n.midi or b.start != k or not 3 <= k-i <= 8
            or not (n.end == k or (n.reason == 'vowel-release' and n.end == k-2))
            or row['sourceEndSeconds'] < f.t[k-1]-.5*f.step or row['sourceEndSeconds'] > f.t[k]+.5*f.step):
        return
    # Find the actual carrier. The other separated part may still be
    # singing, but it must not supply either half of the observation.
    colour = f.curve[:, i:k, 4]
    level = f.curve[:, i:k, 5]
    last = f.voiced[:, k-1]
    body = abs(f.voiced[:, k-2]-n.midi)
    fading = ((abs(f.raw[:, i]-n.midi) < .55) & (colour[:, -1]-colour.min(axis=1) >= 7)
              & (level.max(axis=1)-level[:, -1] >= 3) & (colour[:, -1] > -6)
              & ~np.any(abs(last-n.midi) < .8, axis=1))
    # A fresh attack in the mix is not a breath.
    if f.raw[MIX, k-1] or f.activity[MIX, k-1] > 10:
        return
    if n.end < k:
        # A lost tail needs exact local pitch support before restoring it.
        fading &= np.sum(body < .65, axis=1) >= 3
    else:
        fading &= np.sum(body <= 2, axis=1) >= 2
    if fading[MIX] and fading[1:].any():
        return k-1


def boundaries(f, line, clock, recovered):
    rows = {r['noteId']: r for r in clock}
    notes = line.ordered()
    for a, n, b in zip(notes, notes[1:], notes[2:]):
        i = int(n.start)
        row = rows.get(n.key)
        if (not row or not row.get('sourceIds') or i != n.start or n.spoken or n.reason not in ('', 'vowel-release')
                or b.start-i > 8 or n.key in line.joined or n.key in line.fragments or b.start >= len(f.t)
                or not line.reserved.isdisjoint(range(i, int(b.start)))
                or abs(row['sourceStartSeconds']-f.t[i]) > .5*f.step):
            continue
        if not n.reason and n.key not in recovered and n.key not in line.returns:
            pitch = _accent(f, a, n, b, i)
            if pitch and 38 <= pitch <= 84:
                n.midi, n.reason = pitch, 'vowel-accent'
                continue
        end = _tail(f, a, n, b, i, row)
        if end:
            n.end, n.reason = end, 'vowel-release'
