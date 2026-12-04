import runpy
from fractions import Fraction
from pathlib import Path


def test_shifted_note_and_rest_are_not_correct_in_the_same_measure():
    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    event, score = audit['Printed'], audit['sequence_accuracy']

    def staff(bar):
        return [event(0, 200., 100., 1, 'note', 'C', 4, 0, 'Flute', Fraction(1), bar),
                event(0, 400., 100., 1, 'rest', None, None, 0, 'Flute', Fraction(1), bar, onset=1.)]

    assert score(staff(3), staff(1))['symbolExactAccuracy'] == 1
    assert score(staff(3), staff(1), same_measure=True)['symbolExactAccuracy'] == 0
    assert score(staff(3), staff(3), same_measure=True)['symbolExactAccuracy'] == 1
