import pytest

from scripts.lead_stage_audit import audit, compare


def note(at, midi=60, length=.1):
    return dict(start=at, end=at+length, midi=midi)


def test_one_attack_cannot_cover_two_repeated_notes():
    rows = [note(1), note(1.15)]
    result = compare(rows, [note(.99, length=.4)])
    assert result['hits'] == 1
    assert result['pairs'] == [(0, 0)]
    assert result['missed'] == [1]
    assert result['entirelySilent'] == []
    assert result['f1'] == pytest.approx(2/3)


def test_assignment_prefers_two_valid_attacks_over_one_closer_match():
    result = compare([note(0), note(.12)], [note(.23), note(.1)])
    assert result['pairs'] == [(0, 1), (1, 0)]


def test_octaves_only_consume_unmatched_attacks_and_are_not_hits():
    result = compare([note(1), note(1, 72), note(2)], [note(1, 72), note(2, 48)])
    assert result['hits'] == 1
    assert result['octavePairs'] == [(2, 1)]
    assert result['extra'] == [1]
    assert result['missed'] == [0, 2]


def test_identical_reference_for_each_stage_and_distinct_silence():
    line = [note(.5), note(1), note(1.5)]
    result = audit(dict(reference=line, stages={'raw': line, 'solo': [note(.625)], 'empty': []}))['stages']
    assert result['raw']['f1'] == 1
    assert result['solo']['entirelySilent'] == [1, 2]
    assert result['empty']['precision'] is None
    assert result['empty']['recall'] == 0


@pytest.mark.parametrize('bad', [note(1, 128), note(float('nan')), note(1, length=0),
                                 dict(note(1), vocalDelivery='spoken'), note(0, True)])
def test_no_invalid_or_spoken_anchors(bad):
    with pytest.raises(ValueError):
        compare([note(0)], [bad])
