import hashlib
import json
import subprocess
from pathlib import Path

from server.runtime import runtime_identity


def test_runtime_identity_captures_code_not_weights(tmp_path):
    (tmp_path / 'server').mkdir()
    source = tmp_path / 'server' / 'app.py'
    source.write_text('first')
    first = runtime_identity(tmp_path)
    assert first['workspaceId'] == hashlib.sha256(str(tmp_path.resolve()).encode()).hexdigest()[:16]
    (tmp_path / 'server' / 'cache.bin').write_bytes(b'ignored')
    assert runtime_identity(tmp_path)['codeHash'] == first['codeHash']
    source.write_text('second')
    assert runtime_identity(tmp_path)['codeHash'] != first['codeHash']


def test_node_and_python_use_identical_source_fingerprints(tmp_path):
    (tmp_path / 'server').mkdir()
    (tmp_path / 'server' / 'app.py').write_text('print("合声")\n')
    script = (Path(__file__).resolve().parents[1] / 'scripts/runtime.mjs').as_uri()
    result = subprocess.run(['node', '--input-type=module', '-e',
                             f'import {{runtimeIdentity}} from {json.dumps(script)}; console.log(JSON.stringify(runtimeIdentity(process.argv[1])))', str(tmp_path)],
                            capture_output=True, text=True, check=True)
    node = json.loads(result.stdout)
    python = runtime_identity(tmp_path)
    assert node == {key: python[key] for key in ('workspaceId', 'codeHash')}


def test_reload_waits_for_all_local_jobs_and_blocks_new_submissions(tmp_path):
    from concurrent.futures import Future
    from fastapi.testclient import TestClient
    from unittest.mock import patch
    from server.app import create_app

    app = create_app(tmp_path)
    with TestClient(app) as client:
        queues = app.state.media_managers
        assert app.state.manager.reserve_upload()
        assert queues[0].reserve()
        rendering = Future()
        queues[1].futures['test'] = rendering
        assert client.get('/api/health').json()['activeJobs'] == 3
        assert not app.state.begin_refresh()
        app.state.manager.release_upload()
        queues[0].release()
        assert not app.state.begin_refresh()
        rendering.set_result(None)
        with patch('server.app.runtime_identity', return_value={'codeHash': 'new'}):
            assert client.post('/api/analyze').status_code == 503
        assert app.state.begin_refresh()
        for route in ('/api/analyze', '/api/video', '/api/omr'):
            assert client.post(route).status_code == 503
        assert client.get('/api/health').status_code == 200
