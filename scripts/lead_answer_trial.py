"""Offline test of a repeated backing answer at a same-pitch solo release.

Run with python -m scripts.lead_answer_trial --help. Takes the original Coro
job and its exported first draft. No author stems or reference annotations.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import soundfile as sf
from scipy.signal import correlate, resample_poly

from server.analysis_lock import hold
from server.lead_recovery import _rows


def _read(file):
    return json.loads(file.read_text(encoding="utf-8"))


def _portable_analysis(project):
    # The normal bundle exporter removes these local service URLs.
    analysis = copy.deepcopy(project["source"]["analysis"])
    analysis.pop("rawProjectUrl", None)
    for key in ("leadAudioUrl", "backingAudioUrl", "modelEvidenceUrl"):
        analysis.get("quality", {}).pop(key, None)
    return analysis


def _end(note):
    return note["start"] + note["duration"]


def _touches(note, a, b):
    return note["start"] < b - 1e-5 and _end(note) > a + 1e-5


def _divergences(sung, mixed, isolated, protected, beat):
    """Only consider endpoints where one decoder heard a definite release."""
    for i, row in enumerate(sung):
        note = row["note"]
        if not i or note["id"] in protected or note.get("vocalDelivery") == "spoken":
            continue
        prior = sung[i-1]
        a, b, pitch = row["start"], row["end"], row["midi"]
        if (prior["note"].get("vocalDelivery") == "spoken" or prior["midi"] != pitch
                or a-prior["end"] > .065 or not .65*beat <= b-a <= 3.5*beat
                or (i+1 < len(sung) and sung[i+1]["start"]-b < .75*beat)):
            continue
        for name, line in (("mixed", mixed), ("isolated", isolated)):
            ends = any(abs(n["end"]-a) < .05 and n["midi"] == pitch for n in line)
            covered = sum(max(0, min(b, n["end"])-max(a, n["start"])) for n in line)
            if ends and covered < .1*(b-a):
                yield dict(note=note, start=a, end=b, release=name)
                break


def _features(audio):
    mid, side = audio.mean(axis=1), (audio[:, 0]-audio[:, 1])*.5
    magnitude = np.abs(np.fft.rfft(mid*np.hanning(len(mid))))
    freq = np.fft.rfftfreq(len(mid), 1/12000)
    high = magnitude[(freq > 1600) & (freq < 3600)].sum()
    low = magnitude[(freq > 250) & (freq < 1000)].sum()
    level = np.linalg.norm(mid)
    return dict(width=float(np.linalg.norm(side)/max(1e-6, level)),
                brightness=float(high/max(.001, low)), level=float(level/math.sqrt(len(mid))))


def _observations(audio, sung, endings, beat):
    rate = audio.samplerate
    divisor = math.gcd(rate, 12000)

    def window(start, duration):
        audio.seek(int(start*rate))
        samples = audio.read(int(duration*rate), dtype="float32", always_2d=True)
        return resample_poly(samples, 12000//divisor, rate//divisor, axis=0)

    for event in endings:
        a, b = event["start"], event["end"]
        if a < beat or b > audio.frames/rate:
            continue
        before = _features(window(a-.85*beat, .80*beat))
        after = _features(window(a, min(beat*1.65, b-a)))
        if (before["width"] < .10 or after["width"] >= .75*before["width"]
                or after["brightness"] < 2*before["brightness"] or after["brightness"] <= 2.5
                or after["level"] < max(.0001, .45*before["level"])):
            continue
        # A pitch match alone also finds the same vowel on unrelated words.
        # Look for reused audio at independent attacks on the recording grid.
        length = min(.5, max(.22, .9*beat))
        snippet = window(a, length).mean(axis=1)
        hits = {}
        for row in sung:
            if row["midi"] != event["note"]["midi"] or row["note"].get("vocalDelivery") == "spoken":
                continue
            distance = (row["start"]-a)/beat
            target = a + round(distance)*beat
            if (abs(distance) < 6 or abs(distance-round(distance)) > .45
                    or target < .02 or target+length+.02 > audio.frames/rate):
                continue
            other = window(target-.02, length+.04).mean(axis=1)
            score = correlate(other, snippet, "valid")/(np.linalg.norm(snippet)*np.linalg.norm(other)+1e-7)
            if np.max(score) >= .70:
                hits[round(target-.02+np.argmax(score)/12000, 3)] = round(float(np.max(score)), 4)
        if hits:
            yield {**event, "before": before, "after": after, "matches": hits}


def _paired(observations):
    # The two releases must be supported by different decodes and a common
    # third occurrence. One repeated hook is insufficient evidence.
    return [a for a in observations if any(
        b["release"] != a["release"] and b["note"]["midi"] == a["note"]["midi"]
        and any(abs(x-y) < .5 for x in a["matches"] for y in b["matches"])
        for b in observations)]


def detect(directory, project):
    ev = _read(directory/"quality-evidence.json")
    trace = ev.get("foregroundPath")
    lead = next((p for p in project["parts"] if p["id"] == "game-vocals" and p["role"] == "lead"), None)
    if not trace or not lead or not 20 <= project["tempo"] <= 300:
        return []
    alt = _read(directory/"branch-scores/notation.json")
    sung = _rows((lead["notes"], ev["game"]["details"]["timing"]))
    mixed = _rows((trace["mixedNotesBefore"], ev["mixedSingingScore"]["details"]["timing"]))
    isolated = _rows((alt["notes"], alt["details"]["timing"]))
    protected = {n["noteId"] for n in trace.get("phraseRecovery", {}).get("events", [])}
    if not sung or not mixed or not isolated:
        return []
    beat = 60/project["tempo"]
    endings = list(_divergences(sung, mixed, isolated, protected, beat))
    if len(endings) < 2:
        return []
    with sf.SoundFile(directory/"stem-vocals.wav") as audio:
        if audio.channels != 2:
            return []
        return _paired(list(_observations(audio, sung, endings, beat)))


def _seat(voices, note):
    a, b = note["start"], _end(note)
    pitches = [(i, n) for i, v in enumerate(voices) for n in v["notes"]
               if n["midi"] is not None and _touches(n, a, b)]
    for rank, voice in enumerate(voices):
        if voice["role"] != "harmony" or voice.get("muted") or not voice.get("range") or voice["volume"] <= 0:
            continue
        replaced = [n for i, n in pitches if i == rank]
        if not replaced or any(n["origin"] != "arranged" or _end(n) > b+.5 for n in replaced):
            continue
        ids = {n["id"] for n in replaced}
        if any(n.get(link) and (n["id"] in ids or n[link] in ids)
               for n in voice["notes"] for link in ("tieTo", "slurTo")):
            continue
        for shift in (0, 12, -12):
            pitch = note["midi"] + shift
            low, high = voice["range"]
            if not low <= pitch <= high:
                continue
            if any((pitch > n["midi"] if i < rank else pitch < n["midi"])
                   or abs(n["midi"]-pitch) in (1, 11, 13) for i, n in pitches if i != rank):
                continue
            notes = [n for n in voice["notes"] if n["id"] not in ids]
            cost = abs(shift)/12
            for n in replaced:
                if a-n["start"] >= .5:
                    notes.append({**n, "duration": a-n["start"]})
                cost += abs(n["midi"]-pitch)+2*max(0, _end(n)-b)+max(0, min(.5, a-n["start"]))
            answer = {**note, "midi": pitch, "id": "response-"+note["id"], "origin": "arranged", "lyric": "da"}
            notes.append(answer)
            notes.sort(key=lambda n: n["start"])
            if any(_end(x) > y["start"]+1e-5 for x, y in zip(notes, notes[1:])):
                continue
            idx = notes.index(answer)
            for n in notes[max(0, idx-1):idx] + notes[idx+1:idx+2]:
                if n["midi"] is not None:
                    cost += max(0, abs(n["midi"]-pitch)-4)
            yield cost, voice, notes, dict(part=voice["id"], answer=answer, replaced=replaced, shift=shift)


def route(source, draft, findings):
    """All-or-nothing experiment on an unedited, aligned five-person draft."""
    meta = draft["arrangement"]
    analysis = source["source"]["analysis"]
    if (not findings or meta.get("locks") or meta.get("revision") != 1 or meta["options"].get("transpose")
            or analysis.get("leadOwnership") or analysis.get("confirmedBranchPhrases")
            or any(source[key] != draft[key] for key in ("tempo", "timeSignature", "measures"))
            or meta.get("measureMap") != list(range(1, source["measures"]+1))
            or any(n.get("origin") == "manual" for p in draft["parts"] for n in p["notes"])
            or [p["id"] for p in draft["parts"]] != ["solo", "voice-s", "voice-a", "voice-t", "voice-b"]):
        return None
    candidate = copy.deepcopy(draft)
    solo, *voices = candidate["parts"]
    original = next((p for p in source["parts"] if p["id"] == "game-vocals"), None)
    if not original or original["notes"] != solo["notes"]:
        return None
    moves = []
    for event in findings:
        note = event["note"]
        if (note not in solo["notes"] or note.get("origin") != "transcribed" or note.get("vocalDelivery") == "spoken"
                or any(note.get(link) or any(n.get(link) == note["id"] for n in solo["notes"])
                       for link in ("tieTo", "slurTo"))):
            return None
        choice = min(_seat(voices, note), key=lambda x: x[0], default=None)
        if not choice:
            return None
        _, voice, notes, receipt = choice
        voice["notes"] = notes
        solo["notes"].remove(note)
        moves.append({**event, **receipt})
    candidate["title"] += " · 句尾交接实验"
    candidate["source"].setdefault("warnings", []).append(
        "试验版把同音句尾交给其他团员。原谱和首稿保留，编配报告来自首稿。请复核交接口与换气。")
    return candidate, moves


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job", type=Path, required=True, help="Original local analysis directory")
    parser.add_argument("--bundle", type=Path, required=True, help="First exported .coro with original recording")
    parser.add_argument("--out", type=Path, required=True, help="New private directory for the experimental copy")
    args = parser.parse_args()
    project = _read(args.job/"project.json")
    upload = _read(args.job/"request.json")["uploadSha256"]
    with ZipFile(args.bundle) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        workspace = manifest["workspace"]
        saved = workspace["source"]
        if (saved["id"] != project["id"] or workspace.get("comparison")
                or not any(a["sha256"] == upload and hashlib.sha256(archive.read(a["path"])).hexdigest() == upload
                           for a in manifest["assets"])
                or _portable_analysis(saved) != _portable_analysis(project)
                or any(saved[key] != project[key] for key in ("tempo", "timeSignature", "measures", "chords"))
                or [p["notes"] for p in saved["parts"]] != [p["notes"] for p in project["parts"]]):
            parser.error("Expected the matching, unedited first export and original audio")
        with hold():
            findings = detect(args.job, project)
        result = route(saved, workspace["arrangement"], findings)
        args.out.mkdir(mode=0o700)
        report = {"version": "answer-trial-1", "written": bool(result), "referenceNotesUsed": False,
                  "findings": findings, "moves": result[1] if result else []}
        (args.out/"report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        if result:
            workspace["comparison"] = workspace["arrangement"]
            workspace["arrangement"] = result[0]
            (args.out/"arrangement.json").write_text(json.dumps(result[0], ensure_ascii=False), encoding="utf-8")
            with ZipFile(args.out/"trial.coro", "x") as target:
                for name in archive.namelist():
                    data = json.dumps(manifest, ensure_ascii=False) if name == "manifest.json" else archive.read(name)
                    target.writestr(name, data)
        print(f"Local trial: {len(report['moves'])} handoffs. See {args.out/'report.json'}")


if __name__ == "__main__":
    main()
