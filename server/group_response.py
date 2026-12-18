"""Detect an independent group entry using only this take's acoustic evidence."""
import numpy as np

from .stereo_vocal import _level, stereo_witness


def group_entries(notes, clock, harmony, stereo_path, backing, beat, check):
    if len(notes) < 24 or len(harmony) < 8 or not 0 < beat <= 3:
        return []
    layers = stereo_witness(stereo_path, check, min_width=.15)
    if not layers:
        return []
    mid, side = layers
    by_id = {r['noteId']: r for r in clock}
    rows, runs = [], []
    for n in notes:
        t = by_id.get(n['id'])
        if not t or t.get('fallback') is not False or n.get('origin') != 'transcribed' or n.get('lyric'):
            return []
        a, b = t['sourceStartSeconds'], t['sourceEndSeconds']
        if not 0 <= a < b <= min(len(mid), len(backing))*.01+.02:
            return []
        v = max(1e-5, _level(mid, a, b))
        record = dict(note=n, a=a, b=b, width=_level(side,a,b)/v, backing=_level(backing,a,b)/v)
        if not runs or a-rows[-1]['b'] >= 3*beat:
            runs.append([])
        rows.append(record)
        runs[-1].append(record)
    # An otherwise centred lead is necessary. A wide stereo mix, duet or
    # rotating cast alone is not evidence of a transfer to the ensemble.
    center = [r for r in rows if r['width'] < .085 and r['backing'] < .12]
    if len(center) < max(20, .65*len(rows)):
        return []
    typical = float(np.median([r['width'] for r in center]))
    # Do not displace a recognizable restatement of the centred solo.
    known = {tuple(r['note']['midi'] for r in center[i:i+5]) for i in range(len(center)-4)
             if center[i+4]['b']-center[i]['a'] < 8*beat}
    decisions = []
    for run in runs:
        if (len(run) < 10 or run[-1]['b']-run[0]['a'] < 10*beat
                or any(r['note'].get('vocalDelivery') == 'spoken' for r in run)):
            continue
        width = float(np.median([r['width'] for r in run]))
        if width < max(.18, 4*typical) or np.median([r['backing'] for r in run]) < .12:
            continue
        if sum(r['width'] > max(.12, 2*typical) for r in run) < .8*len(run):
            continue
        # Measure the backing decoder on the same score clock, requiring
        # partly independent pitches and articulation throughout this phrase.
        different, total, entries = 0., 0., set()
        for row in run:
            n = row['note']
            total += n['duration']
            for m in harmony:
                if m.get('midi') is None or m.get('vocalDelivery') == 'spoken':
                    continue
                overlap = min(n['start']+n['duration'], m['start']+m['duration']) - max(n['start'], m['start'])
                if overlap > 1e-5 and abs(n['midi']-m['midi']) % 12 not in (0, 1, 11):
                    different += overlap
                    entries.add(m['id'])
        if len(entries) < 8 or different < max(4., .12*total):
            continue
        if any(tuple(r['note']['midi'] for r in run[i:i+5]) in known for i in range(len(run)-4)):
            continue
        decisions.append(dict(events=[{k:r['note'][k] for k in ('id','start','duration','midi')} for r in run],
                              width=round(width, 4), contrast=round(different/total, 4)))
    return decisions
