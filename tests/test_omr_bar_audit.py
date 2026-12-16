import runpy
from fractions import Fraction
from pathlib import Path


def test_rests_with_a_printed_ledger_have_the_same_value_as_regular_rests(monkeypatch):
    from server import omr_systems
    from server.omr_vector import Glyph, Staff

    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    reader = audit['printed_events']
    glyphs = [Glyph(0xe4f4, 70, 80, 110, 118), Glyph(0xe4f5, 190, 200, 110, 118)]
    monkeypatch.setitem(reader.__globals__, 'read_page', lambda *a: (glyphs, {}, [], []))
    monkeypatch.setitem(reader.__globals__, 'staff_boxes', lambda rows: [Staff(60, 100, 10, 0, 300)])
    monkeypatch.setitem(reader.__globals__, '_accidental_origins', lambda *a: {})
    for name in ('_printed_arcs', '_tie_ends', '_ledger_rules'):
        monkeypatch.setitem(reader.__globals__, name, lambda *a: [])
    monkeypatch.setattr(omr_systems, 'system_plan', lambda *a: [])
    assert [(n.kind, n.length) for n in reader(None, 1)] == [('rest', 4), ('rest', 2)]


def test_shifted_note_and_rest_are_not_correct_in_the_same_measure():
    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    event, score = audit['Printed'], audit['sequence_accuracy']

    def staff(bar):
        return [event(0, 200., 100., 1, 'note', 'C', 4, 0, 'Flute', Fraction(1), bar),
                event(0, 400., 100., 1, 'rest', None, None, 0, 'Flute', Fraction(1), bar, onset=1.)]

    assert score(staff(3), staff(1))['symbolExactAccuracy'] == 1
    assert score(staff(3), staff(1), same_measure=True)['symbolExactAccuracy'] == 0
    assert score(staff(3), staff(3), same_measure=True)['symbolExactAccuracy'] == 1


def test_reference_flat_crosses_system_only_with_both_tie_halves():
    from server.omr_vector import Staff

    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    event = audit['Printed']
    first = event(1, 270., 45., 1, 'note', 'G', 2, -1, 'Bass', Fraction(1), 7)
    staff = Staff(10, 50, 10, 0, 300)
    next_staff = Staff(110, 150, 10, 0, 300)
    def continuation(arcs, part='Bass', explicit=False):
        second = event(1, 40., 145., 2, 'note', 'G', 2, 0, part, Fraction(4), 8, system=1)
        audit['_whole_tie_carries']([(first, staff, True, [(271, 299, 52, 6)]), (second, next_staff, explicit, arcs)])
        return second.alter
    incoming = [(20, 39, 152, 5)]
    assert continuation(incoming) == -1
    assert continuation([]) == continuation(incoming, 'Cello') == continuation(incoming, explicit=True) == 0
    assert continuation([(20, 39, 138, -5)]) == 0


def test_exactness_pairs_whole_tokens_so_an_extra_rest_cannot_steal_a_correct_one():
    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    event, score = audit['Printed'], audit['sequence_accuracy']
    printed = [event(0, 100., 100., 1, 'rest', None, None, 0, 'Flute', Fraction(2), 3),
               event(0, 400., 100., 1, 'rest', None, None, 0, 'Flute', Fraction(1, 2), 3),
               event(0, 700., 90., 1, 'note', 'G', 5, 0, 'Flute', Fraction(1), 3),
               event(0, 1000., 100., 1, 'rest', None, None, 0, 'Flute', Fraction(1, 2), 3)]
    found = [event(0, 0, 0, 1, 'rest', None, None, 0, 'Flute', Fraction(2), 3, onset=0.),
             event(0, 0, 0, 1, 'rest', None, None, 0, 'Flute', Fraction(1, 2), 3, onset=2.),
             event(0, 0, 0, 1, 'rest', None, None, 0, 'Flute', Fraction(1), 3, onset=2.5),
             event(0, 0, 0, 1, 'note', 'G', 5, 0, 'Flute', Fraction(1), 3, onset=3.5),
             event(0, 0, 0, 1, 'rest', None, None, 0, 'Flute', Fraction(1, 2), 3, onset=4.5)]
    result = score(printed, found, same_measure=True)
    assert result['counts']['restsExact'] == 3 and result['counts']['notesExact'] == 1
    assert result['misses'] == []


def test_a_whole_note_second_stays_in_its_chord_column_and_a_bar_rest_reads_first():
    audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/audit-omr-vector.py'))
    event, score = audit['Printed'], audit['sequence_accuracy']
    # E-flat4 + A-flat4 whole notes with F4 displaced a head width right.
    printed = [event(0, 100., 120., 1, 'note', 'E', 4, -1, 'Piano', Fraction(4), 1),
               event(0, 100., 100., 1, 'note', 'A', 4, -1, 'Piano', Fraction(4), 1),
               event(0, 215., 112., 1, 'note', 'F', 4, 0, 'Piano', Fraction(4), 1),
               event(0, 600., 130., 1, 'rest', None, None, 0, 'Piano', Fraction(4), 2)]
    found = [event(0, 0, 0, 1, 'note', 'F', 4, 0, 'Piano', Fraction(4), 1),
             event(0, 0, 0, 1, 'note', 'E', 4, -1, 'Piano', Fraction(4), 1),
             event(0, 0, 0, 1, 'note', 'A', 4, -1, 'Piano', Fraction(4), 1),
             event(0, 0, 0, 1, 'rest', None, None, 0, 'Piano', Fraction(4), 2)]
    assert score(printed, found, space=83.0, same_measure=True)['symbolExactAccuracy'] == 1
