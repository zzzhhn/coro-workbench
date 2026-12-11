from copy import deepcopy

import pytest

from server.singing_score import resolve_chunk_seams


def recognition():
    a = dict(id='a', start=11.997, end=12.55, midi=69, midiFloat=69.12, segment=0)
    b = dict(id='b', start=12.006, end=12.55, midi=69, midiFloat=69.04, segment=1)
    segments = []
    for offset, owned, ev in [(0, [0., 12.], a), (10, [2., 14.], b)]:
        segments.append({'offsetSeconds': offset, 'durationSeconds': 16., 'ownedOnsets': owned,
            'regions': [{'start': ev['start'] - offset, 'end': ev['end'] - offset,
                         'midiFloat': ev['midiFloat'], 'voiced': True}]})
    return [a, b], segments


def test_two_window_copies_do_not_become_a_short_attack_or_grace():
    events, contexts = recognition()
    pristine = deepcopy(events)
    old, _ = resolve_chunk_seams(events)
    assert old[0]['end'] - old[0]['start'] == pytest.approx(.009)
    result, audit = resolve_chunk_seams(events, segments=contexts)
    assert [(r['start'], r['end'], r['midi']) for r in result] == [(11.997, 12.55, 69)]
    assert result[0]['sourceIds'] == ['a', 'b']
    assert audit[0]['action'] == 'same-attack-in-adjacent-windows'
    assert events == pristine


@pytest.mark.parametrize('kind', ['missing-context', 'same-window', 'nonadjacent', 'off-boundary', 'wrong-syllable',
    'two-attacks', 'short-real-note', 'different-midi', 'different-float', 'mismatched-release', 'far-start',
    'extra-region-other-voice', 'missing-region', 'uncertain-clock', 'missing-segment'])
def test_ambiguous_or_musically_distinct_attacks_are_not_deduplicated(kind):
    events, segments = recognition()
    a, b = events
    if kind == 'missing-context': segments = []
    elif kind == 'same-window': b['segment'] = 0
    elif kind == 'nonadjacent': b['segment'] = 2
    elif kind == 'off-boundary': segments[1]['ownedOnsets'][0] += .2
    elif kind == 'wrong-syllable': b['wordId'] = 'other'
    elif kind == 'two-attacks': a['end'] = b['start']
    elif kind == 'short-real-note':
        a['end'] = b['end'] = 12.09
        for s in segments: s['regions'][0]['end'] = 12.09 - s['offsetSeconds']
    elif kind == 'different-midi': b['midi'] = 70
    elif kind == 'different-float': b['midiFloat'] = 68.77; segments[1]['regions'][0]['midiFloat'] = 68.77
    elif kind == 'mismatched-release': b['end'] += .05; segments[1]['regions'][0]['end'] += .05
    elif kind == 'far-start': a['start'] -= .1; segments[0]['regions'][0]['start'] -= .1
    elif kind == 'extra-region-other-voice':
        # One window really reported another pitch inside what would be collapsed.
        segments[0]['regions'].append({'start': 12.20, 'end': 12.25, 'voiced': True, 'midiFloat': 70.})
    elif kind == 'missing-region': segments[1]['regions'] = []
    elif kind == 'uncertain-clock': segments[0]['offsetSeconds'] = float('nan')
    elif kind == 'missing-segment': del b['segment']
    result, audit = resolve_chunk_seams(events, segments=segments)
    assert [e['id'] for e in result] == ['a', 'b']
    assert all(e['action'] != 'same-attack-in-adjacent-windows' for e in audit)
