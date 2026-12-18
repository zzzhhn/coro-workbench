#!/usr/bin/env python3
"""Independent, read-only reference scoring for Coro ScoreProject JSON files."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
from dataclasses import dataclass

import librosa
import numpy as np

VERSION = "independent-vocal-eval-1"
SR = 12_000
HOP = 600
STEP = HOP / SR
PITCH_WINDOW = 1024
PITCH_TOLERANCE = 0.65
MIN_FRAME_SUPPORT = dict(lead=100, stable=100, backing=40, instrument=40, pure_backing=20)
WEIGHTS = dict(lead=25, pitch=30, phrase=25, backing=10, instrument=10)


@dataclass
class Stem:
    active: np.ndarray
    silent: np.ndarray
    valid: np.ndarray
    stable: np.ndarray
    midi: np.ndarray
    db: np.ndarray
    receipt: dict


@dataclass
class Project:
    data: dict
    kind: str
    receipt: dict


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def decode(path):
    if not path.is_file():
        raise ValueError(f"Reference audio must be a local file: {path}")
    data = subprocess.check_output([
        "ffmpeg", "-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1",
        "-protocol_whitelist", "file,pipe", "-i", str(path),
        "-f", "f32le", "-ac", "1", "-ar", str(SR), "pipe:1",
    ])
    return np.frombuffer(data, dtype="<f4")


def intervals(mask):
    edges = np.diff(np.r_[False, mask, False].astype(np.int8))
    return [(int(a), int(b)) for a, b in zip(np.flatnonzero(edges == 1), np.flatnonzero(edges == -1))]


def seconds(count):
    return round(int(count) * STEP, 4)


def longest(mask):
    return max((end - start for start, end in intervals(mask)), default=0)


def missing_stem(length):
    empty = np.zeros(length, dtype=bool)
    missing = np.full(length, np.nan)
    return Stem(empty, empty.copy(), empty.copy(), empty.copy(), missing, missing.copy(),
                {"status": "not supplied"})


def read_stem(path, offset, length, use_pitch):
    if path is None:
        return missing_stem(length)
    data = decode(path)
    if not np.isfinite(data).all():
        raise ValueError(f"Non-finite reference samples: {path}")
    offset_samples = round(offset * SR)
    padding = PITCH_WINDOW // 2
    first = offset_samples + HOP // 2 - padding
    last = first + (length - 1) * HOP + PITCH_WINDOW
    padded = np.zeros(last - first, dtype=np.float32)
    left, right = max(0, first), min(last, len(data))
    if right > left:
        padded[left-first:right-first] = data[left:right]

    samples = librosa.util.frame(padded, frame_length=PITCH_WINDOW, hop_length=HOP).T
    energy = np.sqrt(np.mean(samples[:, padding-HOP//2:padding+HOP//2] ** 2, axis=1))
    starts = offset_samples + np.arange(length) * HOP
    valid = (starts >= 0) & (starts + HOP <= len(data))
    reference = float(np.percentile(energy[valid], 95)) if valid.any() else 0.
    if reference == 0 and valid.any():
        nonzero = energy[valid & (energy > 0)]
        if nonzero.size:
            reference = float(np.percentile(nonzero, 95))
    db = np.full(length, np.nan)
    db[valid] = 20 * np.log10(np.maximum(1e-6, energy[valid] / reference)) if reference else -120.
    active, silent = db >= -24, db < -40
    stable = np.zeros(length, dtype=bool)
    midi = np.full(length, np.nan)
    if use_pitch and active.any():
        hz = librosa.yin(padded, fmin=60, fmax=700, sr=SR, frame_length=PITCH_WINDOW,
                         hop_length=HOP, center=False)
        score = np.zeros(length)
        for i in np.flatnonzero(active):
            center = starts[i] + HOP // 2
            if center - padding < 0 or center + padding > len(data):
                continue
            period = round(SR / hz[i])
            chunk = samples[i]
            a, b = chunk[period:], chunk[:-period]
            a, b = a - a.mean(), b - b.mean()
            norm = np.sqrt(np.dot(a, a) * np.dot(b, b))
            if norm:
                score[i] = np.dot(a, b) / norm
        midi = 69 + 12 * np.log2(hz / 440)
        good = active & (score >= .72)
        aligned = np.stack((midi[:-2], midi[1:-1], midi[2:]))
        stable[1:-1] = good[:-2] & good[1:-1] & good[2:] & (np.ptp(aligned, axis=0) <= 1.)

    return Stem(active, silent, valid, stable, midi, db, {
        "path": str(path.resolve()), "sha256": digest(path), "offsetSeconds": offset,
        "decodedMonoSha256": hashlib.sha256(data.tobytes()).hexdigest(),
        "fileSeconds": round(len(data) / SR, 6), "validSeconds": seconds(int(valid.sum())),
        "rmsReference": reference,
    })


def read_project(path, view, grade):
    raw = json.loads(path.read_text())
    if not isinstance(raw, dict):
        raise ValueError(f"Expected a JSON object: {path}")
    workspace = raw.get("workspace", raw)
    if isinstance(workspace, dict) and isinstance(workspace.get("parts"), list):
        data = workspace
        selected = "standalone"
        kind = "arrangement" if data.get("arrangement") else "source"
    else:
        data = workspace.get(view) if isinstance(workspace, dict) else None
        if not isinstance(data, dict) or not isinstance(data.get("parts"), list):
            raise ValueError(f"Expected ScoreProject or workspace.{view}: {path}")
        selected = kind = view
    if grade != "auto":
        kind = grade
    return Project(data, kind, {
        "path": str(path.resolve()), "sha256": digest(path), "inputView": selected, "gradeMode": kind,
    })


def score_tracks(project, time, bpm_override, offset_override, transpose):
    score = project.data
    audio = score.get("originalAudio") or {}
    tempo = bpm_override if bpm_override is not None else audio.get("tempo", score["tempo"])
    offset = offset_override if offset_override is not None else audio.get("offsetSeconds", 0.)
    if not audio and offset_override is None:
        raise ValueError("Score without originalAudio requires --score-offset")
    if not (math.isfinite(tempo) and tempo > 0 and math.isfinite(offset)):
        raise ValueError("Invalid score source tempo or offset")
    meter = score.get("timeSignature", [4, 4])
    beats_per_bar = meter[0] * 4 / meter[1]
    if beats_per_bar <= 0:
        raise ValueError("Invalid score meter")
    measures = score["measures"]
    arrangement = score.get("arrangement") or {}
    mapping = arrangement.get("measureMap")
    if mapping is None:
        mapping = list(range(1, measures + 1))
    else:
        mapping = (mapping + [None] * measures)[:measures]
    aligned = audio.get("alignedThroughBar", measures)
    mapped = [bar for bar, origin in enumerate(mapping, 1) if origin is not None and bar <= aligned]
    origins = [mapping[i-1] for i in mapped]
    if any(not isinstance(i, int) or i < 1 for i in origins):
        raise ValueError("Invalid source measure mapping")
    duplicated = len(set(origins)) != len(origins)
    identity = not arrangement.get("measureMap") and "alignedThroughBar" not in audio
    lead, backing = (np.zeros((128, len(time)), dtype=bool) for _ in range(2))
    lead_active = np.zeros(len(time), dtype=bool)
    backing_active = np.zeros(len(time), dtype=bool)
    note_counts = {"lead": 0, "harmony": 0}
    for part in score["parts"]:
        role = part.get("role")
        if role not in note_counts:
            continue
        activity, pitches = (lead_active, lead) if role == "lead" else (backing_active, backing)
        for note in part.get("notes", []):
            if note.get("midi") is None or note.get("velocity", 1) <= 0:
                continue
            start, end = note["start"], note["start"] + note["duration"]
            midi = note["midi"] + transpose
            if not (math.isfinite(start) and math.isfinite(end) and end > start
                    and isinstance(midi, int) and 0 <= midi <= 127):
                raise ValueError(f"Invalid note interval or MIDI in {part.get('id')}: {note.get('id')}")
            note_counts[role] += 1
            if identity:
                spans = [(start, end)]
            else:
                spans = []
                for bar in range(max(0, math.floor(start / beats_per_bar)),
                                 min(measures, math.ceil(end / beats_per_bar))):
                    origin = mapping[bar]
                    if origin is None or bar + 1 > aligned:
                        continue
                    delta = (origin - bar - 1) * beats_per_bar
                    spans.append((max(start, bar * beats_per_bar) + delta,
                                  min(end, (bar + 1) * beats_per_bar) + delta))
            for a, b in spans:
                lo, hi = np.searchsorted(time, [offset + a * 60 / tempo, offset + b * 60 / tempo])
                activity[lo:hi] = True
                if note.get("vocalDelivery") != "spoken":
                    pitches[midi, lo:hi] = True
    clock = {
        "offsetSeconds": offset, "sourceBpm": tempo, "pitchShiftSemitones": transpose,
        "unmappedScoreBars": sorted(set(range(1, measures + 1)) - set(mapped)),
        "duplicatedSourceBars": duplicated, "scoreEvents": note_counts,
    }
    return lead_active, backing_active, lead, backing, clock


def phrase_bounds(active):
    ticks = np.flatnonzero(active)
    boundaries = np.flatnonzero(np.diff(ticks) - 1 >= round(.4 / STEP)) + 1
    return [(int(group[0]), int(group[-1] + 1)) for group in np.split(ticks, boundaries)
            if len(group) >= round(.6 / STEP)]


def window_list(length, bounds):
    windows = []
    start = 0
    for a, b in bounds:
        if windows and a - windows[-1][2] < round(4 / STEP):
            name, left, _ = windows.pop()
            windows.append((name, left, b))
        else:
            if a > start:
                windows.append(("lead rest", start, a))
            windows.append(("lead phrase group", a, b))
        start = b
    if start < length:
        windows.append(("lead rest", start, length))
    return [(name, seconds(a), seconds(b)) for name, a, b in windows]


def fraction(num, den):
    return num / den if den else None


def rounded(value):
    return round(float(value), 6) if value is not None else None


def count(mask):
    return int(np.count_nonzero(mask))


def metric(num, den, unit="s"):
    scale = seconds if unit == "s" else int
    return {"numerator": scale(num), "denominator": scale(den), "unit": unit,
            "ratio": rounded(fraction(num, den))}


def score_phrase(a, b, active, stable, solo, correct):
    local = slice(a, b)
    ticks = np.flatnonzero(active[local]) + a
    hits = count(solo[ticks])
    edge_len = round(.25 / STEP)
    head, tail = ticks[ticks < a + edge_len], ticks[ticks >= b - edge_len]
    head_hits, tail_hits = count(solo[head]), count(solo[tail])
    ref_pitch, correct_pitch = count(stable[local]), count(correct[local])
    complete = (
        hits >= len(ticks) * .80 and head_hits >= len(head) * .60
        and tail_hits >= len(tail) * .60
        and (ref_pitch < round(.4 / STEP) or correct_pitch >= ref_pitch * .60)
    )
    return {
        "start": seconds(a), "end": seconds(b),
        "activity": metric(hits, len(ticks)), "head": metric(head_hits, len(head)),
        "tail": metric(tail_hits, len(tail)), "stablePitch": metric(correct_pitch, ref_pitch),
        "complete": complete, "wholePhraseMissing": hits < len(ticks) * .20,
    }


def matching(pitches, midi):
    distances = np.abs(np.arange(128)[:, None] - midi)
    return (pitches & (distances <= PITCH_TOLERANCE)).any(axis=0), (
        pitches & (np.abs(distances - 12) <= PITCH_TOLERANCE)
    ).any(axis=0)


def evaluate(project, time, refs, args):
    lead, backing, instrument = refs
    solo, harmony, solo_pitches, harmony_pitches, clock = score_tracks(
        project, time, args.score_bpm, args.score_offset, args.pitch_shift
    )
    pitch_hit, octave_hit = matching(solo_pitches, lead.midi)
    multi_pitch = solo_pitches.sum(axis=0) > 1
    correct = lead.stable & pitch_hit & ~multi_pitch
    wrong_octave = lead.stable & octave_hit & ~multi_pitch
    backing_hit, _ = matching(harmony_pitches, backing.midi)
    harmony_lead_hit, _ = matching(harmony_pitches, lead.midi)
    distinct = backing.stable & (lead.silent | (
        lead.stable & (np.abs(lead.midi - backing.midi) >= 1.30)
    ))
    pure_backing = backing.active & lead.silent
    pure_instrument = instrument.active & lead.silent & backing.silent
    intruding = (solo | harmony) if project.kind == "source" else solo
    bounds = phrase_bounds(lead.active)
    phrases = [score_phrase(a, b, lead.active, lead.stable, solo, correct) for a, b in bounds]

    def measure(w, a, b, global_scope=False):
        active = count(w & lead.active)
        tp = count(w & lead.active & solo)
        fp = count(w & lead.silent & solo)
        stable = count(w & lead.stable)
        pitch_correct = count(w & correct)
        distinct_count = count(w & distinct)
        backing_correct = count(w & distinct & backing_hit)
        pure_backing_count = count(w & pure_backing)
        bg_intrusion = count(w & pure_backing & solo)
        instrument_count = count(w & pure_instrument)
        instrument_intrusion = count(w & pure_instrument & intruding)
        instrument_run = longest(w & pure_instrument & intruding)
        local_phrases = [p for p in phrases if a <= (p["start"] + p["end"]) / 2 < b]
        complete = sum(p["complete"] for p in local_phrases)
        absent = sum(p["wholePhraseMissing"] for p in local_phrases)
        lead_f1 = fraction(2 * tp, active + tp + fp)
        precision = fraction(tp, tp + fp)
        recall = fraction(tp, active)
        pitch_ratio = fraction(pitch_correct, stable)
        phrase_ratio = fraction(complete, len(local_phrases))
        backing_ratio = fraction(backing_correct, distinct_count)
        if backing_ratio is not None and pure_backing_count >= MIN_FRAME_SUPPORT["pure_backing"]:
            backing_ratio = backing_ratio * .75 + (1 - bg_intrusion / pure_backing_count) * .25
        clean_instrument = fraction(instrument_count - instrument_intrusion, instrument_count)
        supported = {
            "lead": active >= MIN_FRAME_SUPPORT["lead"], "pitch": stable >= MIN_FRAME_SUPPORT["stable"],
            "phrase": len(local_phrases) >= 3, "backing": distinct_count >= MIN_FRAME_SUPPORT["backing"],
            "instrument": instrument_count >= MIN_FRAME_SUPPORT["instrument"],
        }
        ratios = dict(lead=lead_f1, pitch=pitch_ratio, phrase=phrase_ratio,
                      backing=backing_ratio, instrument=clean_instrument)
        scored = {key: value for key, value in ratios.items()
                  if value is not None and (not global_scope or supported[key])}
        weight = sum(WEIGHTS[key] for key in scored)
        total = fraction(100 * sum(WEIGHTS[key] * value for key, value in scored.items()), weight)
        metrics = {
            "lead": {"precision": metric(tp, tp + fp), "recall": metric(tp, active),
                     "ambiguousSoloSeconds": seconds(count(w & lead.valid & ~lead.silent & ~lead.active & solo)),
                     "maxMissRunSeconds": seconds(longest(w & lead.active & ~solo))},
            "pitch": {"correct": metric(pitch_correct, stable),
                      "coveredByPitchedSolo": metric(count(w & lead.stable & solo_pitches.any(axis=0)), stable),
                      "octaveOff": metric(count(w & wrong_octave), stable),
                      "multipleSoloPitches": metric(count(w & lead.stable & multi_pitch), stable),
                      "leadPitchInHarmonyWithoutCorrectSolo": metric(
                          count(w & lead.stable & harmony_lead_hit & ~correct), stable)},
            "phrase": {"complete": metric(complete, len(local_phrases), "phrases"),
                       "wholePhraseMissing": metric(absent, len(local_phrases), "phrases")},
            "backing": {"distinctPitchRecall": metric(backing_correct, distinct_count),
                        "overlapSeconds": seconds(count(w & lead.active & backing.active)),
                        "pureBackingSoloIntrusion": metric(bg_intrusion, pure_backing_count),
                        "pureBackingStatus": "eligible" if pure_backing_count >= MIN_FRAME_SUPPORT["pure_backing"]
                        else "insufficient duration" if pure_backing_count else "no clear frames"},
            "instrument": {"intrusion": metric(instrument_intrusion, instrument_count),
                           "solo": metric(count(w & pure_instrument & solo), instrument_count),
                           "harmony": metric(count(w & pure_instrument & harmony), instrument_count),
                           "maxIntrusionRunSeconds": seconds(instrument_run)},
        }
        result = {
            "start": a, "end": b, "frameSeconds": seconds(count(w)),
            "score": rounded(total), "weightedSupport": weight, "metrics": metrics,
            "componentScores": {key: rounded(100 * value) if value is not None else None
                                for key, value in ratios.items()},
        }
        if global_scope:
            required_refs = [lead, backing, *args.instrument_refs]
            coverage = [count(w & stem.valid) / count(w) for stem in required_refs]
            complete_reference = (
                bool(args.instrument_refs) and min(coverage) >= .98 and not clock["duplicatedSourceBars"]
            )
            gates = {
                "leadPrecision85": (precision or 0.) >= .85,
                "leadRecall85": (recall or 0.) >= .85,
                "stablePitch75": (pitch_ratio or 0.) >= .75,
                "completePhrases80": (phrase_ratio or 0.) >= .80,
                "noWholePhraseMissing": absent == 0,
                "distinctBackingPitch60": distinct_count > 0 and backing_correct / distinct_count >= .60,
                "pureBackingIntrusionAtMost10": bg_intrusion / pure_backing_count <= .10
                if pure_backing_count >= MIN_FRAME_SUPPORT["pure_backing"] else None,
                "instrumentIntrusionAtMost5": instrument_count > 0 and instrument_intrusion / instrument_count <= .05,
                "instrumentIntrusionRunBelow1s": seconds(instrument_run) < 1.,
                "scoreAtLeast70": total is not None and total >= 70.,
            }
            result.update(sufficientSupport=supported, referenceCoverage=[rounded(x) for x in coverage],
                          gates=gates, verdict="insufficient evidence" if not (complete_reference and all(supported.values()))
                          else "pass" if all(v is not False for v in gates.values()) else "fail")
            if clock["duplicatedSourceBars"]:
                result["score"] = None
        return result

    duration = args.duration
    total = measure(np.ones(len(time), dtype=bool), 0., duration, global_scope=True)
    windows = window_list(len(time), bounds) + args.segment
    return {
        "candidate": project.receipt, "clock": clock, "whole": total, "phrases": phrases,
        "segments": [dict(label=label, **measure((time >= a) & (time < b), a, b))
                     for label, a, b in windows],
    }


def labeled_file(value):
    label, sep, path = value.partition("=")
    if not (label and sep and path):
        raise argparse.ArgumentTypeError("expected LABEL=FILE")
    return label, Path(path)


def segment(value):
    try:
        label, start, end = value.rsplit(",", 2)
        start, end = float(start), float(end)
        if not (label and 0 <= start < end and math.isfinite(end)):
            raise ValueError
    except ValueError as exc:
        raise argparse.ArgumentTypeError("expected LABEL,START,END in source seconds") from exc
    return label, start, end


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--score", type=labeled_file, action="append", required=True, metavar="LABEL=FILE")
    parser.add_argument("--view", choices=("source", "arrangement"), default="source")
    parser.add_argument("--grade", choices=("auto", "source", "arrangement"), default="auto")
    parser.add_argument("--lead-stem", type=Path, required=True)
    parser.add_argument("--lead-offset", type=float, default=0.)
    parser.add_argument("--backing-stem", type=Path)
    parser.add_argument("--backing-offset", type=float, default=0.)
    parser.add_argument("--instrument-stem", type=Path, action="append", default=[])
    parser.add_argument("--instrument-offset", type=float, action="append", default=[])
    parser.add_argument("--score-offset", type=float)
    parser.add_argument("--score-bpm", type=float)
    parser.add_argument("--pitch-shift", type=int, default=0)
    parser.add_argument("--duration", type=float, help="authoritative mixed-recording duration in seconds")
    parser.add_argument("--segment", type=segment, action="append", default=[], metavar="LABEL,START,END")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        if len(set(label for label, _ in args.score)) != len(args.score):
            raise ValueError("Candidate labels must be unique")
        projects = [(label, read_project(path, args.view, args.grade)) for label, path in args.score]
        if args.duration is None:
            durations = [(p.data.get("originalAudio") or {}).get("duration") for _, p in projects]
            if not all(duration is not None and math.isfinite(duration) for duration in durations):
                raise ValueError("Set --duration when a score has no originalAudio duration")
            if max(durations) - min(durations) >= STEP:
                raise ValueError("Candidate recording durations differ. Set --duration from the shared mix")
            args.duration = durations[0]
        if not math.isfinite(args.duration) or args.duration < STEP:
            raise ValueError("Invalid recording duration")
        if any(b > args.duration for _, _, b in args.segment):
            raise ValueError("Diagnostic segment exceeds recording duration")
        if args.instrument_offset and len(args.instrument_offset) != len(args.instrument_stem):
            raise ValueError("Specify one --instrument-offset per --instrument-stem, or omit all")
        offsets = args.instrument_offset or [0.] * len(args.instrument_stem)
        if not all(math.isfinite(d) for d in [args.lead_offset, args.backing_offset, *offsets]):
            raise ValueError("Stem offsets must be finite")
        size = math.floor(args.duration * SR / HOP)
        time = (np.arange(size) + .5) * STEP
        lead = read_stem(args.lead_stem, args.lead_offset, size, True)
        backing = read_stem(args.backing_stem, args.backing_offset, size, True)
        args.instrument_refs = [read_stem(path, offset, size, False)
                                for path, offset in zip(args.instrument_stem, offsets)]
        # Distinct tags and filenames can hide duplicate audio. A shared
        # waveform cannot independently establish two different roles.
        seen = {}
        for role, stems in (("lead", [lead]), ("backing", [backing]), ("instrument", args.instrument_refs)):
            for stem in stems:
                key = stem.receipt.get("decodedMonoSha256")
                if not key or not stem.active.any():
                    continue
                if seen.setdefault(key, role) != role:
                    raise ValueError(f"Duplicate decoded audio for {seen[key]} and {role}. "
                                     "Independent stems required, no score written.")
        instrument = missing_stem(size)
        for ref in args.instrument_refs:
            instrument.active |= ref.active
        result = {
            "version": VERSION, "durationSeconds": args.duration, "frameSeconds": STEP, "weights": WEIGHTS,
            "reference": {"lead": lead.receipt, "backing": backing.receipt,
                          "instrument": [ref.receipt for ref in args.instrument_refs]},
            "referenceExposure": {
                "clearLeadSeconds": seconds(count(lead.active)),
                "clearBackingSeconds": seconds(count(backing.active)),
                "clearOverlapSeconds": seconds(count(lead.active & backing.active)),
                "clearPureBackingSeconds": seconds(count(lead.silent & backing.active)),
                "quietButAmbiguousLeadAndActiveBackingSeconds":
                    seconds(count(lead.valid & ~lead.active & ~lead.silent & backing.active)),
                "clearPureBackingIntervals": [[seconds(a), seconds(b)] for a, b in intervals(lead.silent & backing.active)],
                "clearPureInstrumentSeconds": seconds(count(lead.silent & backing.silent & instrument.active)),
            },
            "evaluations": {label: evaluate(project, time, (lead, backing, instrument), args)
                            for label, project in projects},
        }
        serial = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        if args.output:
            args.output.write_text(serial)
            for name, result in result["evaluations"].items():
                whole = result["whole"]
                print(f"{name}  {whole['score']} / 100  {whole['verdict']}  ({whole['weightedSupport']} points supported)")
        else:
            print(serial, end="")
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        parser.exit(2, f"{parser.prog}: {exc}\n")


if __name__ == "__main__":
    main()
