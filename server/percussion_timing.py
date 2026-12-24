"""Local subdivision evidence shared by the two drum-notation paths."""
from __future__ import annotations

import math
from collections import defaultdict


def _tolerance(seconds_per_beat: float) -> float:
    # A complete stroke pair can push the beat together. Limit absolute
    # displacement to 18 ms; distinguish thirds from 3/8 by their spacing.
    return min(.036, .018 / seconds_per_beat)


def hit_beat(at: float, seconds_per_beat: float) -> int:
    """Assign an early downbeat using the same bound as the rhythm detector."""
    return math.floor(at + _tolerance(seconds_per_beat))


def repeated_hit_grids(onsets, seconds_per_beat: float) -> dict[int, int]:
    """Require a repeated rhythm, including its downbeat, on independent beats.

    A clap and a simultaneous hat get one vote together. Do not turn an
    isolated push, flam, or a straight subdivision in another beat into swing.
    """
    tolerance = _tolerance(seconds_per_beat)
    groups = defaultdict(set)
    for at in onsets:
        beat = hit_beat(at, seconds_per_beat)
        if beat >= 0:
            groups[beat].add(at - beat)
    result = {}
    previous = {}
    for beat in sorted(groups):
        times = groups[beat]
        downbeat = min(times, key=abs)
        if abs(downbeat) > tolerance:
            continue
        for grid in (3, 8):
            cells = tuple(sorted({round((t-downbeat) * grid) for t in times}))
            if (cells[0] != 0 or len(cells) < 2 or cells[-1] >= grid
                    or any(abs(t - round(t * grid) / grid) > tolerance or
                           abs(t - downbeat - round((t-downbeat) * grid) / grid) > min(.018, tolerance)
                           for t in times)):
                continue
            # Protect an explicitly repeated short-long binary rhythm, too.
            if grid == 8 and cells not in ((0, 3), (0, 5)):
                continue
            # A full triplet and a pair starting on the beat corroborate
            # their shared subdivision. Both beats still have to fit the
            # same grid independently (no mixed/staggered flams).
            for cell in cells[1:]:
                last = previous.get((grid, cell))
                if last is not None and beat - last <= 4:
                    result[beat] = result[last] = grid
                previous[grid, cell] = beat
            break
    return result
