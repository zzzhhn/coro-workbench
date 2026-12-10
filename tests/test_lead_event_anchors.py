import copy

from server.lead_event_anchors import attach_lead_event_anchors


def test_anchors_use_recorded_sung_time_not_score_beats_and_never_rewrite_notes(tmp_path):
    import json
    p = {'source': {'kind': 'audio', 'analysis': {}}, 'parts': [{'id':'game-vocals','role':'lead',
         'notes':[{'id':'a','midi':58,'start':12.,'duration':.25,'origin':'transcribed'},
                  {'id':'b','midi':61,'start':12.25,'duration':.5,'origin':'manual'}]}]}
    saved = copy.deepcopy(p)
    (tmp_path/'game').mkdir()
    rows = [{'noteId': k,'sourceStartSeconds':6.1576,'sourceEndSeconds':6.4351,'fallback': False} for k in ['a','b']]
    path = tmp_path/'game/score-evidence.json'
    path.write_text(json.dumps({'details':{'timing':rows}}))
    out = attach_lead_event_anchors(tmp_path, p, 'c'*64)
    assert out['source']['analysis']['leadEventAnchors'] == {'version':'lead-event-anchors-1',
        'partId':'game-vocals','uploadSha256':'c'*64,'notes':[{'noteId':'a','startMs':6158,'endMs':6435,'midi':58}]}
    assert p == saved and out['parts'] == p['parts']
    assert attach_lead_event_anchors(tmp_path, p, 'same filename') is p
    path.write_text(json.dumps({'details':{'timing':[rows[0],rows[0]]}}))
    assert attach_lead_event_anchors(tmp_path, p, 'c'*64) is p
