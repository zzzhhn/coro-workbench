import json
import gzip
from pathlib import Path
import subprocess
import sys


def test_timed_excerpt_keeps_inversion_and_refuses_unsupported_clocks(tmp_path):
    clip = {'tags': [], 'alignment': {'swing': 'STRAIGHT', 'user': {'beats': [0, 8], 'times': [11, 15]}},
            'hooktheory': {'id': 'fixture', 'artist': 'test', 'song': 'fixture', 'annotators': ['Test'], 'urls': {'song': 'https://example.org/fixture'}},
            'annotations': {'num_beats': 8, 'meters': [{'beat': 0, 'beats_per_bar': 4, 'beat_unit': 4}],
                            'keys': [{'beat': 0, 'tonic_pitch_class': 0, 'scale_degree_intervals': [2, 2, 1, 2, 2, 2]}],
                            'melody': [{'onset': 1, 'offset': 7, 'octave': 0, 'pitch_class': 7}],
                            'harmony': [{'onset': 0, 'offset': 8, 'root_pitch_class': 0, 'root_position_intervals': [4, 3], 'inversion': 1}]}}
    archive, output = tmp_path / 'clips.json.gz', tmp_path / 'out.json'
    cmd = [sys.executable, str(Path(__file__).resolve().parents[1] / 'scripts/hooktheory-excerpt.py'), str(archive), 'fixture', str(output)]
    def write_clip():
        with gzip.open(archive, 'wt') as stream:
            json.dump({'fixture': clip}, stream)
    write_clip()
    subprocess.run(cmd, check=True)
    s = json.loads(output.read_text())
    assert (s['measures'], s['tempo'], s['parts'][0]['notes'][0]['midi'], s['parts'][0]['notes'][0]['start']) == (2, 120, 67, 1)
    assert s['chords'][0]['symbol'] == 'C/E' and s['chords'][0]['pitches'] == [52, 55, 60]
    assert subprocess.run(cmd, capture_output=True).returncode != 0
    clip['alignment']['swing'] = 'SWING'; write_clip()
    cmd[-1] = str(tmp_path / 'bad.json')
    assert subprocess.run(cmd, capture_output=True).returncode != 0 and not Path(cmd[-1]).exists()
