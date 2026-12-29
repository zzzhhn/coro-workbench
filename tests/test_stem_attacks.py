"""The same drum can have a strong high attack and a low ringing body."""
import numpy as np
import pytest
import soundfile as sf

from server.drum_hits import KICK, RATE, STEM_PROPOSAL_VERSION, resolve_hits


def strokes(tmp_path, kind, times, gain=1.):
    audio = np.zeros(round((times[-1]+.4)*RATE))
    t = np.arange(round(.28*RATE))/RATE
    low = np.sin(2*np.pi*57*t)
    skin = np.sin(2*np.pi*208*t)
    for onset in times:
        tone = low * np.exp(-15*t)
        head = skin * np.exp(-75*t)
        if kind == 'tom':
            head = skin * np.exp(-14*t)
        if kind == 'bass':
            tone = low * np.clip((.25-t)*50, 0, 1)
        if kind == 'click':
            tone, head = low*np.exp(-160*t), skin*np.exp(-160*t)
        if kind == 'shell':
            tone = .01*tone
        frame = round(onset*RATE)
        audio[frame:frame+len(t)] = gain*(.32*tone+.48*head)
    path = tmp_path/'kit.wav'
    sf.write(path, audio, RATE)
    return path


ATTACKS = (.39, .912, 1.288, 1.991, 2.595, 3.048, 3.905, 4.307)


@pytest.mark.parametrize('gain', [1., .08])
def test_stem_follows_irregular_two_band_kicks_even_without_any_previous_labels(tmp_path, gain):
    path = strokes(tmp_path, 'kick', ATTACKS, gain)
    events, report = resolve_hits([], path, from_stem=True)
    assert [e['start'] for e in events] == pytest.approx(ATTACKS, abs=.025)
    assert all(e['midi'] == 36 and e['evidenceOrigins'] == [STEM_PROPOSAL_VERSION] for e in events)
    assert report['proposalVersion'] == STEM_PROPOSAL_VERSION
    assert [r['seconds'] for r in report['recovered'] if r['reason'] == 'two_band_decay'] == [
        e['start'] for e in events]
    assert resolve_hits([], path)[0] == []


@pytest.mark.parametrize('kind', ['tom', 'bass', 'click', 'shell', 'one'])
def test_a_ringing_shell_flat_bass_or_lone_transient_does_not_prove_a_kick(tmp_path, kind):
    path = strokes(tmp_path, kind, ATTACKS if kind != 'one' else ATTACKS[:1])
    events, _ = resolve_hits([], path, from_stem=True)
    assert not any(e['midi'] in KICK for e in events)


def test_kick_evidence_does_not_move_a_hat_or_fill_a_missing_pulse(tmp_path):
    path = strokes(tmp_path, 'kick', ATTACKS)
    audio, rate = sf.read(path)
    t = np.arange(round(rate*.13))/rate
    hats = (.616, 1.62, 2.31, 2.833, 3.57)
    for position in hats:
        a = round(position*rate)
        audio[a:a+len(t)] += .52*np.sin(2*np.pi*5200*t)*np.exp(-55*t)
    sf.write(path, audio, rate)
    events, report = resolve_hits([], path, from_stem=True)
    assert len(events) == len(ATTACKS)+len(hats)
    for midi, expected in [(36, ATTACKS), (42, hats)]:
        assert [e['start'] for e in events if e['midi'] == midi] == pytest.approx(expected, abs=.025)
    assert len(report['recovered']) == len(ATTACKS)


@pytest.mark.parametrize('gain,bright', [(1., .16), (.15, .25)])
@pytest.mark.parametrize('control', ['kick', 'tom', 'tick', 'flat', 'isolated'])
def test_masked_body_needs_decay_and_independent_examples(tmp_path, gain, bright, control):
    # An unrelated bright attack just as the foot comes down can win
    # the first 20 ms. The low body is a better witness for that drum.
    t = np.arange(round(.28*RATE))/RATE
    signal = np.zeros(10*RATE)
    tone = lambda hz, decay: np.sin(2*np.pi*hz*t) * np.exp(-decay*t)
    masked = tuple(at+4.6 for at in ATTACKS)
    clean = ATTACKS if control != 'isolated' else ATTACKS[:1]
    for at in (*clean, *masked):
        body = .32*tone(59, 15)
        shell = .48*tone(199, 75)
        if at in masked:
            shell = .20*tone(199, 14 if control == 'tom' else 75) + bright*tone(1320, 38)
            if control == 'tick':
                body = .32*tone(59, 165)
            if control == 'flat':
                body = .32*tone(59, 0)
        i = round(at*RATE)
        signal[i:i+len(t)] = gain*(body+shell)
    path = tmp_path/'combined.wav'
    sf.write(path, signal, RATE)
    hits, info = resolve_hits([], path, from_stem=True)
    recovered = [e['start'] for e in hits if e['midi'] in KICK and e['start']>4.6]
    assert recovered == pytest.approx(masked if control == 'kick' else [], abs=.025)
    if control == 'kick':
        assert sum(e['midi'] in KICK for e in hits) == len(clean)+len(masked)
        restored = [e for e in info['recovered'] if e.get('reason') == 'masked_kick_body']
        assert len(restored) == len(masked)
        assert all(4 <= e['otherAttacks'] <= len(clean) for e in restored)


@pytest.mark.parametrize('count, decay, expected', [(6, 23, True), (2, 23, False), (6, 6, False)])
def test_two_bright_bands_need_recurring_decay_not_just_a_loud_transient(tmp_path, count, decay, expected):
    path = strokes(tmp_path, 'kick', ATTACKS)
    audio, rate = sf.read(path)
    t = np.arange(round(.19 * rate))/rate
    shell = .25*np.sin(2*np.pi*850*t)*np.exp(-decay*t)
    brush = .2*np.sin(2*np.pi*6130*t)*np.exp(-45*t)
    accents = [.65, 1.55, 2.28, 2.805, 3.68, 4.07][:count]
    for at in accents:
        k = round(at * rate)
        audio[k:k+len(t)] += shell + brush
    sf.write(path, audio, rate)
    events, report = resolve_hits([], path, from_stem=True)
    assert [e['start'] for e in events if e['midi'] == 36] == pytest.approx(ATTACKS, abs=.025)
    recovered = [e for e in report['recovered'] if e['reason'] == 'repeated_noise_decay']
    assert [e['seconds'] for e in recovered] == pytest.approx(accents if expected else [], abs=.025)
    if expected:
        assert all(e['otherAttacks'] >= 3 for e in recovered)
        assert [e['start'] for e in events if e['midi'] == 38] == pytest.approx(accents, abs=.025)


@pytest.mark.parametrize('count, noise, decay, expected', [
    (8, .08, 11, True), (2, .08, 11, False), (8, 0, 11, False),
    (8, .08, 1, False), (8, .08, 90, False),
])
def test_ringing_snare_needs_a_recurring_noise_tail_and_shell(tmp_path, count, noise, decay, expected):
    # The shell dominates the noisy head of the snare, even in the low band.
    # No regular beat grid, and no stroke in the long gap.
    t = np.arange(round(RATE * .28)) / RATE
    tone = lambda hz: np.sin(2 * np.pi * hz * t)
    body = .3 * tone(184) + .16 * tone(78)
    burst = noise * (tone(1280) + tone(6230))
    audio = np.zeros(RATE * 5)
    for at in ATTACKS[:count]:
        i = round(at * RATE)
        audio[i:i+len(t)] = (body + burst) * np.exp(-decay * t)
    path = tmp_path / 'drums.wav'
    sf.write(path, audio, RATE)
    hits, _ = resolve_hits([], path, from_stem=True)
    assert [e['start'] for e in hits if e['midi'] == 38] == pytest.approx(ATTACKS if expected else [], abs=.025)
    assert not any(e['midi'] in KICK for e in hits)


def varied_kit(tmp_path, bpm, *, decay=14, subdivisions=7, clicks=8, hats=7, offset=0):
    beat = 60/bpm
    audio = np.zeros(round(20*beat*RATE))
    t = np.arange(round(.28*RATE))/RATE

    def tone(hz, drop):
        return np.sin(2*np.pi*hz*t) * np.exp(-drop*t)

    def hit(at, body):
        a = round(at*beat*RATE)
        audio[a:a+len(t)] += body

    for i in range(1, 11):
        hit(i, .27*tone(846, 24) + .18*tone(6160, 44) + .087*tone(200, 58))
        hit(i+2/3, .32*tone(58, 16) + .39*tone(210, 75))
    for i in range(1, subdivisions+1):
        hit(i+1/3, .024*(tone(2420, 92)+tone(7421, 92)))
    for i in range(1, clicks+1):
        hit(10+i, .09*tone(2368, 36))
    for i in range(1, hats+1):
        hit(10.5+i, .09*tone(6610, decay))
    path = tmp_path/'varied.wav'
    sf.write(path, audio, RATE)
    return resolve_hits([], path, from_stem=True, grid={'bpm': bpm, 'offsetSeconds': offset})


@pytest.mark.parametrize('bpm', [83, 100, 123])
def test_isolated_colours_and_quiet_thirds_keep_the_recorded_clock(tmp_path, bpm):
    events, info = varied_kit(tmp_path, bpm)
    for midi, count, start in [(38, 10, 1), (36, 10, 1+2/3), (42, 7, 1+1/3), (37, 8, 11), (46, 7, 11.5)]:
        times = [e['start'] for e in events if e['midi'] == midi]
        assert times == pytest.approx([(i+start)*60/bpm for i in range(count)], abs=.018)
    assert all(c['otherAttacks'] >= 3 for c in info['colours'])
    assert not info['claimsInstrumentTruth']


@pytest.mark.parametrize('params', [{'offset': .09}, {'subdivisions': 2}, {'subdivisions': 0}])
def test_transient_and_recurrence_both_required_for_a_quiet_third(tmp_path, params):
    events, info = varied_kit(tmp_path, 100, decay=65, clicks=2, **params)
    assert not any(e['midi'] in (37, 46) for e in events)
    assert not any(e.get('reason') == 'subdivision_transient' for e in info['recovered'])
