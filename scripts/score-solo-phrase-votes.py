"""After listening, interpret an exported ballot with the matching private key. Never applies edits."""
import argparse
import hashlib
import json
from pathlib import Path


def tally(freeze_path, key_path, ballot_path):
    freeze_bytes = freeze_path.read_bytes()
    freeze = json.loads(freeze_bytes); key_bytes = key_path.read_bytes(); key = json.loads(key_bytes)
    ballot = json.loads(ballot_path.read_bytes())
    if (hashlib.sha256(key_bytes).hexdigest() != freeze['mappingSha256'] or ballot.get('version') != 1
            or ballot.get('freeze') != hashlib.sha256(freeze_bytes).hexdigest()):
        raise ValueError('This ballot/key does not belong to this frozen comparison.')
    owners = {w['id']:song for song, info in freeze['songs'].items() for w in info['windows']}
    votes = ballot['votes']
    if (len(owners) != 8 or len(set(owners.values())) != 2 or set(key) != set(owners) or not isinstance(votes,dict)
            or not set(votes) <= set(key) or any(v not in ('X','Y','tie','neither') for v in votes.values())
            or any(set(v) != {'X','Y'} or set(v.values()) != {'A','B'} for v in key.values())):
        raise ValueError('Invalid or unexpected listening window, vote or mapping.')
    counts={k:0 for k in ('A','B','tie','neither')}; won=set()
    for i,v in votes.items():
        result = key[i].get(v,v); counts[result]+=1
        if result=='B': won.add(owners[i])
    complete=len(votes)==len(owners)
    return {'complete':complete,'missing':sorted(set(key)-set(votes)),'counts':counts,
            'blindGate':(counts['B']>=4 and counts['A']<=1 and won==set(owners.values())) if complete else None,
            'releaseDecision':'not-authorized', 'requires':['no confirmed new wrong octave, voice switch or lost reattack',
                'hand-score protection on every frozen section','new official upload verification']}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ('freeze','private_key','ballot'): p.add_argument(arg,type=Path)
    args=p.parse_args(); print(json.dumps(tally(args.freeze,args.private_key,args.ballot),indent=2))
