"""Short backing contours left outside a paired decoder's lead window."""
from zipfile import BadZipFile

import numpy as np

from .vocal_plateau import _slice, _track


def _runs(t, supported):
    hits = t[supported]
    for run in np.split(hits, np.flatnonzero(np.diff(hits) > .045)+1):
        if len(run) >= 8 and run[-1]-run[0] >= .069:
            yield run


def _contour(tracks, guide, end, origin, beat):
    onset = guide['start'] + guide['duration']
    start, stop = origin + onset*beat, origin + end*beat
    (t, mix), (b, back), (s, solo) = [_slice(track, start, stop) for track in tracks]
    if (not len(t) or not np.array_equal(t, b) or not np.array_equal(t, s)
            or np.mean(np.isfinite(solo)) > .25):
        return
    pitch = guide['midi']
    # A leaking instrument can be louder than the voice. Require a stable
    # rise in both vocal contours, followed by a distinct, supported landing.
    peaks = []
    for m in range(pitch+1, min(pitch+5, 89)):
        same = (abs(mix-m) < .48) & (abs(back-m) < .48)
        for run in _runs(t, same):
            if run[0]-start <= .5*beat and run[-1]-run[0] >= .1:
                peaks.append((len(run), m, run))
    if not peaks:
        return
    _, top, peak = max(peaks, key=lambda v: v[0])
    landings = []
    for m in range(top-7, top-1):
        # The back line alone may fall an octave as its level falls.
        # Do not accept octave ambiguity throughout either plateau.
        unison = abs(back-m) < .5
        same = (t > peak[-1]) & (abs(mix-m) < .48) & (unison | (abs(back+12-m) < .5))
        for run in _runs(t, same):
            if run[0]-peak[-1] > .55*beat or np.sum((t >= run[0]) & (t <= run[-1]) & same & unison) < 3:
                continue
            landings.append((len(run), m, run))
    if not landings:
        return
    _, low, landing = max(landings, key=lambda v: v[0])
    def grid(ts):
        return round(4*(float(ts)-origin)/beat)/4
    a, b, c = grid(peak[0]), grid(landing[0]), grid(landing[-1]+.01)
    if not onset <= a < b < c <= end or c-a > 2:
        return
    # An unpaired guide can be an early onset from the fading lead. Only
    # move the arranged pickup when both contours reject the old window
    # and the pickup is audible immediately before the rising gesture.
    before = [_slice(track, origin+guide['start']*beat, start) for track in tracks[:2]]
    head = (t < peak[0]) & (abs(mix-pitch) < .5) & ((abs(back-pitch)<.5) | (abs(back+12-pitch)<.5))
    delayed = (a > onset and head.sum() >= 5 and abs(t[head][0]-start) <= .125*beat
               and all(len(p) >= 8 and (abs(p-pitch) < .5).sum() <= 1 for _, p in before))
    pickup = onset if delayed else guide['start']
    return pickup, [dict(start=at, duration=until-at, midi=m, sourceStartMs=round(1000*float(run[0])),
                 sourceEndMs=round(1000*float(run[-1]))+10, supportFrames=len(run))
            for at, until, m, run in [(a,b,top,peak), (b,c,low,landing)]]


def attach_release_turns(directory, project):
    """Attach optional evidence only. The arrangement chooses a singer."""
    source = project.get('source', {})
    analysis = source.get('analysis', {})
    layers = analysis.get('independentVocals') or {}
    grid = analysis.get('rhythm') or {}
    tempo, origin = grid.get('bpm'), grid.get('offsetSeconds')
    if (source.get('kind') != 'audio' or project.get('arrangement') or not tempo or origin is None
            or layers.get('version') != 'independent-vocals-1' or layers.get('bpm') != tempo
            or layers.get('offsetSeconds') != origin or project.get('tempo') != tempo):
        return project
    lead = next((p for p in project['parts'] if p['id'] == layers['partId'] and p['role'] == 'lead'), None)
    guide = next((p for p in project['parts'] if p['id'] == layers['backingPartId'] and p['role'] == 'harmony'), None)
    if not lead or not guide or guide.get('roleSource') == 'manual':
        return project
    pairs = {tuple(n['id'] for n in q['notes'][-2:]) for q in layers.get('phrases', [])
             if q.get('branch') == 'backing' and q.get('kind') in ('duet','harmony')}
    if not pairs:
        return project
    notes, turns, tracks = guide['notes'], [], None
    for j, g in enumerate(notes):
        if (j < 2 or (notes[j-2]['id'], notes[j-1]['id']) not in pairs
                or g.get('origin') != 'transcribed' or g.get('midi') is None or g.get('vocalDelivery')
                or not .25 <= g['duration'] <= 1 or notes[j-1]['start']+notes[j-1]['duration'] != g['start']):
            continue
        at = g['start']
        end = min(at+2.5, project['measures']*4,
                  notes[j+1]['start'] if j+1 < len(notes) else float('inf'),
                  min((n['start'] for n in lead['notes'] if n['start']+n['duration'] > at), default=float('inf')))
        if end - at - g['duration'] < .75:
            continue
        if tracks is None:
            try:
                tracks = [_track(directory/f/'vocals-fcpe.npz') for f in ('game','backing','branch-scores')]
            except (OSError, ValueError, KeyError, EOFError, BadZipFile):
                return project
        contour = _contour(tracks, g, end, origin, 60/tempo)
        if contour:
            pickup, line = contour
            turns.append(dict(guide={k:g[k] for k in ('id','start','midi','duration')}, pickup=pickup, notes=line))
    if not turns:
        return project
    return {**project, 'source': {**source, 'analysis': {
        **analysis, 'independentVocals': {**layers, 'releaseTurns': turns}}}}
