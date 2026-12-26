import json
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from fastapi.testclient import TestClient

from server.app import create_app


KEY = 'c' * 64
URL = '/api/listening/' + KEY


def press(section='A'):
    return {'id': str(uuid4()), 'created': 500, 'updated': 500, 'point': {
        'section': section, 'partIds': ['desk1', 'desk2'], 'bar': 3, 'beatInBar': 1.5,
        'beat': 8.5, 'sourceBar': 4, 'referenceBar': 3, 'sourceSeconds': 6.25,
        'scoreSeconds': 4.25, 'from': 6.5, 'to': 10.5, 'audible': ['desk1'], 'playing': True,
        'tempo': 120, 'memo': ''}}


def test_chord_across_tabs_is_durable_and_stale_edits_cannot_undo_deletion(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        notes = [press(section) for section in 'SATMBOV']
        with ThreadPoolExecutor(6) as pool:
            records = list(pool.map(lambda n: client.post(URL, json=n).json(), notes))
        assert records == notes
        old = notes[0]
        edited = dict(old, updated=501, point=dict(old['point'], memo='第二拍没有进声'))
        assert client.post(URL, json=edited).json() == edited
        removed = dict(old, updated=502, point=None)
        assert client.post(URL, json=removed).json() == removed
        assert client.post(URL, json=edited).json() == removed
        assert client.get('/api/listening/' + 'd' * 64).json()['changes'] == []
    with TestClient(create_app(tmp_path)) as other:
        result = other.get(URL).json()
        assert result == json.loads((tmp_path / 'listening' / (KEY + '.json')).read_text())
        assert len(result['changes']) == 7 and removed in result['changes']
        assert other.get('/api/projects').json()['projects'] == []


def test_bad_payload_or_damaged_file_never_replaces_feedback(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        m = press('S')
        assert client.post(URL, json=m, headers={'Origin': 'https://elsewhere.invalid'}).status_code == 403
        assert client.post(URL+'z', json=m).status_code == 404
        for invalid in [{'section':'X'}, {'from':9}, {'memo':'x'*801}, {'url':'private recording'}]:
            assert client.post(URL, json=dict(m, point={**m['point'], **invalid})).status_code == 422
        assert client.post(URL, content=b'x'*65537).status_code == 413
        assert not (tmp_path / 'listening').exists()
        assert client.post(URL, json=m).status_code == 200
        path = tmp_path / 'listening' / (KEY+'.json')
        path.write_bytes(b'{')
        assert client.post(URL, json=press()).status_code == 409
        assert path.read_bytes() == b'{'
