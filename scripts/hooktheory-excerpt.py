"""Convert one attributed Sheet Sage / Hooktheory clip, never infer the rest of a song.

python3 scripts/hooktheory-excerpt.py Hooktheory.json.gz CLIP_ID NEW_SOURCE.json
Only constant-meter, constant-key, straight clips with a two-anchor user clock
and supported chord qualities are admitted. See scripts/render-auditions.md.
"""
import argparse
import gzip
import json
from datetime import datetime, timezone
from pathlib import Path

NAMES = ('C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B')
QUALITY = {(4, 3): '', (3, 4): 'm', (3, 3): 'dim', (4, 4): 'aug',
           (4, 3, 3): '7', (3, 4, 3): 'm7', (4, 3, 4): 'maj7'}
LICENSE = 'https://creativecommons.org/licenses/by-nc-sa/3.0/'


def convert(row):
    credit, a, align = row['hooktheory'], row['annotations'], row['alignment']
    meter, key = a['meters'], a['keys']
    clock = align.get('user') or {}
    beats, times = clock.get('beats', []), clock.get('times', [])
    if ('TEMPO_CHANGES' in row['tags'] or align['swing'] != 'STRAIGHT' or len(meter) != 1 or len(key) != 1
            or meter[0]['beat'] != 0 or key[0]['beat'] != 0 or meter[0]['beat_unit'] != 4
            or len(times) != 2 or beats != [0, a['num_beats']] or times[1] <= times[0]):
        raise ValueError('Unsupported clock, meter, swing, or key; not flattening the clip.')
    measures, partial = divmod(a['num_beats'], meter[0]['beats_per_bar'])
    if partial or measures <= 0:
        raise ValueError('Partial or empty bar count')
    scale = {(2, 2, 1, 2, 2, 2): '', (2, 1, 2, 2, 1, 2): 'm'}[tuple(key[0]['scale_degree_intervals'])]
    tempo = round(60 * a['num_beats'] / (times[1] - times[0]), 4)
    now = datetime.now(timezone.utc).isoformat()
    title = credit['song'].replace('-', ' ')
    meta = f"{credit['artist'].replace('-', ' ').title()} · TheoryTab: {', '.join(credit['annotators'])} / Sheet Sage"
    caveat = f"TheoryTab section {credit['id']}; user alignment {times[0]}-{times[1]} seconds. Not a full-song audio transcription. Register follows the Sheet Sage example."
    score = dict(version=1, id=credit['id'], title=title + ' · 标注选段', composer=meta,
                 key=NAMES[key[0]['tonic_pitch_class']] + scale, timeSignature=[meter[0]['beats_per_bar'], 4],
                 tempo=tempo, measures=int(measures), createdAt=now, updatedAt=now, parts=[], chords=[],
                 source=dict(kind='manual', reviewPending=True, warnings=[caveat, credit['urls']['song'],
                             'Sheet Sage / Hooktheory annotations, CC BY-NC-SA 3.0: ' + LICENSE]))
    for idx, role, name, program, patch in [('lead', 'lead', 'Vocal', 52, 'voice'), ('harmony', 'harmony', '和弦标注', 0, 'acoustic_grand_piano')]:
        score['parts'].append(dict(id=idx, role=role, name=name, shortName=name, program=program, instrument=patch,
                                   clef='treble', color='#81583d', volume=.8, pan=0, muted=False, solo=False, notes=[]))
    def event(idx, midi, n, velocity):
        if not (0 <= n['onset'] < n['offset'] <= a['num_beats'] and 0 <= midi <= 127):
            raise ValueError('Pitch or duration outside clip')
        return dict(id=idx, midi=midi, start=n['onset'], duration=n['offset'] - n['onset'], velocity=velocity)
    for i, n in enumerate(a['melody']):
        score['parts'][0]['notes'].append(event(f'mel-{i}', 12 * (5 + n['octave']) + n['pitch_class'], n, .8))
    for i, c in enumerate(a['harmony']):
        root, intervals, inv = c['root_pitch_class'], tuple(c['root_position_intervals']), c['inversion']
        stack = [48 + root]
        for interval in intervals:
            stack.append(stack[-1] + interval)
        if not 0 <= inv < len(stack):
            raise ValueError('Unknown inversion')
        pitches = stack[inv:] + [p + 12 for p in stack[:inv]]
        symbol = NAMES[root] + QUALITY[intervals] + ('/' + NAMES[pitches[0] % 12] if inv else '')
        score['chords'].append(dict(symbol=symbol, pitches=pitches, start=c['onset'], duration=c['offset'] - c['onset']))
        score['parts'][1]['notes'].extend(event(f'ch-{i}-{j}', p, c, .65) for j, p in enumerate(pitches))
    return score


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('clip')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    with gzip.open(args.archive, 'rt') as stream:
        score = convert(json.load(stream)[args.clip])
    with args.output.open('x', encoding='utf-8') as stream:
        json.dump(score, stream, ensure_ascii=False)
