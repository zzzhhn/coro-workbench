"""Only the clock of the current take can put an offline word on a Solo."""

from copy import deepcopy
from types import SimpleNamespace

import pytest

from server import local_words as local
from server.storage import Cancelled, atomic_json, read_json
from server.sung_words import align_words

UPLOAD = 'a' * 64


def stream(*words):
    return {
        'segments': [
            dict(
                start=0.0,
                end=8.0,
                avg_logprob=-0.18,
                no_speech_prob=0.02,
                compression_ratio=1.0,
                words=[dict(word=t, start=a, end=b, probability=0.98) for t, a, b in words],
            )
        ]
    }


def example():
    notes = [dict(id=str(i), start=i, duration=1, origin='transcribed', midi=60 + i) for i in range(5)]
    timing = [
        dict(
            noteId=str(i),
            sourceStartSeconds=1 + i * 0.4,
            sourceEndSeconds=1.39 + i * 0.4,
            scoreStartSeconds=11 + i,
            scoreEndSeconds=12 + i,
            fallback=False,
        )
        for i in range(5)
    ]
    stream1 = stream(
        ('莫', 0.15, 1.15), ('忘', 1.15, 1.62), ('早', 1.72, 2.11), ('安', 2.12, 2.53), ('moon', 2.52, 3.2)
    )
    return notes, timing, dict(vocals=stream1, lead=deepcopy(stream1))


@pytest.mark.parametrize('issue', ['none', 'occupied', 'no-gap', 'outside'])
def test_after_breath_needs_a_free_attack_inside_the_following_word(issue):
    notes, clock, _ = example()
    bounds = [(1, 1.4), (1.4, 1.96), (2.3, 2.7), (2.7, 2.94), (2.95, 3.3)]
    for row, (a, b) in zip(clock, bounds):
        row.update(sourceStartSeconds=a, sourceEndSeconds=b, scoreStartSeconds=a)
    if issue == 'occupied':
        notes[-1]['lyric'] = 'keep'
    if issue == 'no-gap':
        clock[1]['sourceEndSeconds'] = 2.28
    if issue == 'outside':
        clock[-1]['sourceStartSeconds'] = 3.22
    s = stream((' 天空', 1.32, 2.56), (' 蓝', 2.56, 3.15))
    out = align_words(notes, clock, {'vocals': s, 'lead': deepcopy(s)})
    assert [r['noteId'] for r in out if r['basis'] == 'after-breath'] == (
        ['2', '3', '4'] if issue == 'none' else [])


def test_redistribute_an_internal_boundary_only_with_a_complete_undivided_phrase():
    notes, timing, _ = example()
    timing[1]['sourceEndSeconds'] = 1.68
    timing[2]['sourceStartSeconds'] = 1.69
    s = stream((' 雨后', .6, 1.40), (' 路边', 1.40, 2.5))
    streams = {'vocals': s, 'lead': deepcopy(s)}
    got = align_words(notes, timing, streams)
    assert [(r['noteId'], r['text']) for r in got] == list(zip('0123', '雨后路边'))
    assert not any(r['text'] in '雨后' for r in align_words(notes[:3], timing[:3], streams))
    notes[1]['lyric'] = 'keep'
    assert not align_words(notes, timing, streams)


def test_after_a_gap_first_word_owns_first_attack_and_uses_recording_clock():
    notes, timing, streams = example()
    state = deepcopy((notes, timing, streams))
    got = align_words(notes, timing, streams)
    assert [w['text'] for w in got] == ['莫', '忘', '早', '安', 'moon']
    assert [w['noteId'] for w in got] == list('01234')
    assert all(w['support'] == 2 for w in got)
    assert (notes, timing, streams) == state


def test_tied_continuation_spoken_edited_and_uncertain_notes_stay_clear():
    ns, clock, streams = example()
    ns[0]['tieTo'] = '1'
    ns[2]['vocalDelivery'] = 'spoken'
    ns[3]['lyric'] = 'manual'
    clock[-1]['fallback'] = True
    assert [w['text'] for w in align_words(ns, clock, streams)] == ['莫']
    assert not align_words(ns, clock + [clock[0]], streams)
    assert not align_words(ns + [ns[0]], clock, streams)


def test_same_channel_repeats_missing_malformed_and_hallucinated_text():
    ns, t, s = example()
    bad = stream(('[music]', 0, 2), ('!?!', 2, 2.2), ('0', 2, 2.4), ('two words', 2.5, 2.8), ('end', 3, 3))
    assert not align_words(ns, t, {'vocals': bad, 'lead': bad})
    other = deepcopy(s['lead'])
    other['segments'][0]['no_speech_prob'] = 0.97
    s['lead'] = other
    s['vocals']['segments'] *= 2
    assert not align_words(ns, t, s)
    assert not align_words(ns, t, {})


def test_grouped_word_requires_as_many_recorded_attacks_or_reliable_split_times():
    n, t, _ = example()
    word = stream(('별빛', 1.0, 1.8))
    segments = {'vocals': word, 'analysis': word}
    assert [r['text'] for r in align_words(n, t, segments)] == ['별', '빛']
    assert not align_words(n[:1], t, segments)
    segments['analysis'] = stream(('별', 1.0, 1.4), ('빛', 1.4, 1.8))
    assert [r['text'] for r in align_words(n, t, segments)] == ['별', '빛']


def project():
    notes, clock, streams = example()
    a = dict(
        version='lead-event-anchors-1',
        partId='game-vocals',
        uploadSha256=UPLOAD,
        notes=[
            dict(noteId=n['id'], midi=n['midi'], startMs=1000 + 400 * i, endMs=1390 + 400 * i)
            for i, n in enumerate(notes)
        ],
    )
    game = dict(lyricsProvided=False, inference=dict(sourceSha256='vocal', referenceUsed=False))
    p = dict(
        parts=[dict(id='game-vocals', role='lead', notes=notes)],
        source=dict(kind='audio', analysis=dict(leadEventAnchors=a, game=game)),
    )
    return p, clock, streams


def test_an_isolated_spoken_pickup_needs_three_matching_channels_and_retains_its_delivery():
    p, t, s = project()
    notes = p['parts'][0]['notes']
    notes[2].update(vocalDelivery='spoken', unvoicedPickup=True, duration=.5, start=2.5)
    notes[1]['duration'] = .5
    assert not any(r['noteId'] == '2' for r in local.suggestions(p, UPLOAD, 'vocal', t, s))
    s['analysis'] = deepcopy(s['lead'])
    rows = local.suggestions(p, UPLOAD, 'vocal', t, s)
    label = local.with_suggestions(p, rows)['source']['analysis']['sungWords']
    assert next(w for w in label['words'] if w['noteId'] == '2')['spoken']
    assert notes[2]['vocalDelivery'] == 'spoken'
    del notes[2]['unvoicedPickup']
    assert not any(r['noteId'] == '2' for r in local.suggestions(p, UPLOAD, 'vocal', t, s))


def test_upload_stem_event_binding_and_no_music_changes():
    p, t, s = project()
    original = deepcopy(p)
    assert not local.suggestions(p, 'b' * 64, 'vocal', t, s)
    assert not local.suggestions(p, UPLOAD, 'other', t, s)
    rows = local.suggestions(p, UPLOAD, 'vocal', t, s)
    assert len(rows) == 5
    draft = local.with_suggestions(p, rows)
    assert draft['parts'] == p['parts'] and p == original
    assert len(draft['source']['analysis']['sungWords']['words']) == 5
    assert 'segments' not in str(draft)
    t[0]['sourceStartSeconds'] += 0.02
    assert all(r['noteId'] != '0' for r in local.suggestions(p, UPLOAD, 'vocal', t, s))
    p['parts'][0]['notes'][0]['lyric'] = 'stay'
    assert not local.suggestions(p, UPLOAD, 'vocal', t, s)


def test_disabled_missing_failed_and_cancelled(tmp_path, monkeypatch):
    p, t, s = project()
    request = {'uploadSha256': UPLOAD}
    status = SimpleNamespace(update=lambda *args: None, check_cancelled=lambda: None)
    monkeypatch.setenv('CORO_SUNG_WORDS', 'off')
    assert local.attach(tmp_path, p, request, status) is p
    monkeypatch.delenv('CORO_SUNG_WORDS')
    monkeypatch.setenv('CORO_WHISPER_DIR', str(tmp_path))
    assert local.attach(tmp_path, p, request, status) is p
    monkeypatch.setattr(local, 'local_model', lambda: tmp_path)

    def fail(*a, **k):
        raise ValueError('not available')

    monkeypatch.setattr(local, 'run_helper', fail)
    assert local.attach(tmp_path, p, dict(**request, lyrics_lrc='line'), status) is p
    failed = local.attach(tmp_path, p, request, status)
    assert failed['parts'] == p['parts'] and failed['source']['warnings']

    def cancel(*a, **k):
        raise Cancelled()

    monkeypatch.setattr(local, 'run_helper', cancel)
    with pytest.raises(Cancelled):
        local.attach(tmp_path, p, request, status)


def test_placement_record_does_not_require_or_read_any_other_score(tmp_path, monkeypatch):
    p, clock, streams = project()
    game = tmp_path / 'game'
    game.mkdir()
    for k, info in streams.items():
        wav = tmp_path / local.FILES[k]
        wav.write_bytes(k.encode())
        info['sha256'] = local.file_sha256(wav)
    p['source']['analysis']['game']['inference']['sourceSha256'] = streams['vocals']['sha256']
    atomic_json(game / 'sung-words.json', dict(version=local.VERSION, streams=streams))
    atomic_json(game / 'score-evidence.json', dict(details=dict(timing=clock)))
    (tmp_path / 'weights.safetensors').write_bytes(b'fixture')
    monkeypatch.setattr(local, 'local_model', lambda: tmp_path)
    monkeypatch.setattr(local, 'run_helper', lambda *a, **k: None)
    status = SimpleNamespace(update=lambda *a: None, check_cancelled=lambda: None)
    request = dict(uploadSha256=UPLOAD)
    got = local.attach(tmp_path, p, request, status)
    assert got['parts'] == p['parts'] and len(read_json(game / 'word-placement.json')['matches']) == 5
    (tmp_path / 'stem-lead.wav').write_bytes(b'changed')
    assert 'sungWords' not in local.attach(tmp_path, p, request, status)['source']['analysis']


def test_keep_a_syllable_on_one_attested_vowel_across_the_slide():
    from server.sung_words import _attacks
    from server.lead_event_anchors import vowel_links

    notes, clock, *_ = example()
    notes[0]['slurTo'] = notes[1]['id']
    clock[0]['sourceEndSeconds'] = clock[1]['sourceStartSeconds']
    clock[0]['sourceIds'] = clock[1]['sourceIds'] = ['one']
    assert vowel_links(notes, clock) == {'1': '0'}
    anchors = _attacks(notes, clock)
    assert [(a.id, a.start, a.end) for a in anchors][:1] == [('0', 1, 1.79)]
    assert len(anchors) == 4
    assert not vowel_links(notes, [*clock, clock[0]])
    for altered in ({'sourceIds': ['two']}, {'sourceStartSeconds': 1.49}, {'fallback': True}):
        assert not vowel_links(notes, [clock[0], dict(clock[1], **altered), *clock[2:]])
    notes[1]['lyric'] = 'oh'
    assert not vowel_links(notes, clock)


def test_language_needs_the_middle_of_the_recording_too():
    confident = {'ko': 0.78, 'en': 0.19}
    intro = {'en': 0.96}
    assert local._consensus([intro, confident, confident, confident]) == 'ko'
    assert local._consensus([intro, confident, intro, confident]) is None
    assert local._consensus([{}, {}, confident, confident]) is None
    assert local._consensus([{'en': 0.35, 'ja': 0.4}] * 4) is None
    assert local._consensus([{}] * 4) is None
    assert local._consensus([{'zh': 0.92}] * 4) == 'zh'
    assert local._vocal_language([], None) is None


@pytest.mark.parametrize(
    'context',
    [
        'clear',
        'a-channel-objected',
        'not-repeated',
        'different-context',
        'edited',
        'tied',
        'spoken',
        'bad-clock',
        'ambiguous',
        'silence',
        'noise',
    ],
)
@pytest.mark.parametrize('syllable', ['blue', '光'])
def test_missing_syllable_requires_the_current_three_transcripts_and_a_free_attack(context, syllable):
    words = [
        ('one', 0.2, 0.5),
        (syllable, 0.5, 0.8),
        ('now', 0.8, 1.1),
        ('one', 2.2, 2.5),
        (syllable, 2.5, 2.8),
        ('now', 2.8, 3.1),
    ]
    notes = [dict(id=str(i), start=i, duration=1, midi=60, origin='transcribed') for i in range(len(words))]
    clock = [
        dict(
            noteId=str(i),
            sourceStartSeconds=a,
            sourceEndSeconds=b,
            scoreStartSeconds=i / 2,
            scoreEndSeconds=(i + 1) / 2,
            fallback=False,
        )
        for i, (_, a, b) in enumerate(words)
    ]
    inputs = {k: stream(*words) for k in ('analysis', 'vocals', 'lead')}
    for s in inputs.values():
        row = s['segments'][0]['words']
        row[4]['probability'] = 0.46
        if context == 'not-repeated':
            row[1]['word'] = 'new'
        if context == 'different-context':
            row[0]['word'] = 'other'
        if context == 'bad-clock':
            row[4]['end'] = row[4]['start']
        if context == 'silence':
            row[4].update(start=1.3, end=1.5)
    first = inputs['analysis']['segments'][0]['words']
    if context == 'a-channel-objected':
        first[4]['word'] = 'new'
    if context == 'ambiguous':
        first.insert(4, first[4].copy())
    if context == 'spoken':
        notes[4]['vocalDelivery'] = 'spoken'
    if context == 'tied':
        notes[3]['tieTo'] = '4'
    if context == 'edited':
        notes[4]['lyric'] = 'mine'
    if context == 'noise':
        inputs['lead']['segments'][0]['no_speech_prob'] = 0.45
    initial = deepcopy((notes, clock, inputs))
    words_out = align_words(notes, clock, inputs)
    assert initial == (notes, clock, inputs)
    recovery = [row for row in words_out if row['noteId'] == '4']
    if context == 'clear':
        assert len(recovery) == 1 and recovery[0]['text'] == syllable
        assert recovery[0]['support'] == 3 and recovery[0]['basis'] == 'bracketed-word'
    else:
        assert not recovery


def test_a_late_asr_word_can_use_two_clocks_but_not_a_gap_in_the_score():
    words = [
        ('by', 0.2, 0.5),
        ('your', 0.5, 0.8),
        ('side', 0.8, 1.1),
        ('by', 1.8, 2.72),
        ('your', 2.72, 2.8),
        ('side', 2.8, 3.1),
    ]
    notes = [dict(id=str(i), start=i, duration=1, midi=60, origin='transcribed') for i in range(6)]
    timed = words[:3] + [('by', 1.8, 2.2), ('your', 2.2, 2.8), ('side', 2.8, 3.1)]
    clock = [
        dict(
            noteId=str(i),
            sourceStartSeconds=a,
            sourceEndSeconds=b,
            scoreStartSeconds=i / 2,
            scoreEndSeconds=(i + 1) / 2,
            fallback=False,
        )
        for i, (_, a, b) in enumerate(timed)
    ]
    data = {k: stream(*words) for k in ('analysis', 'vocals', 'lead')}
    data['lead']['segments'][0]['words'][4]['end'] = 2.72
    result = align_words(notes, clock, data)
    assert [(row['noteId'], row['text']) for row in result] == [(str(i), w[0]) for i, w in enumerate(words)]
    assert result[4]['basis'] == 'bracketed-word'
    clock[4]['sourceEndSeconds'] = 2.43
    assert '4' not in {row['noteId'] for row in align_words(notes, clock, data)}
