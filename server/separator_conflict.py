"""Opt-in, local research-only separator cross-check. Never changes score events."""

from __future__ import annotations

import json
import logging
import math
from pathlib import Path

from . import config
from .separator_stems import KARA2_SHA256 as KARA_SHA, job_stems, stem_hashes
from .storage import Cancelled, read_json

VERSION = "separator-conflict-1"
MODEL_SHA = "d3aa262ac01df870b9fc033e9c7b6cad33fe04fc9c148b6c40841326a515a0e0"
CONFIG_SHA = "cd37b0dcc285fc22d88090415722ac7127ee1d9ea2f3346c3b8d8fcc61e0c74b"
ENGINE_REVISION = "25f44ffb55ee3c301281bba21b2d6d311cb69ae2"
FIELD = "separatorConflictReview"


def runtime_health():
    base = config.MODELS_DIR
    files = (
        "karaoke-becruily/mel_band_roformer_karaoke_becruily.ckpt",
        "karaoke-becruily/config_karaoke_becruily.yaml",
        "melband-roformer/.venv/bin/python",
        "melband-roformer/source/utils.py",
        "lead-separation/kara2.onnx",
    )
    return {
        "ready": all((base / f).is_file() for f in files),
        "version": VERSION,
        "note": "本机研究模型；只标出两个分离器意见相反的短段，不判定正确主唱。推理时校验权重。",
    }


def primary_receipt_matches(directory, source, hashes, frames):
    # Either production path can create the playable stems. Accept a whole matching run, never pieces of two.
    for name in ("backing/kara2/evidence.json", "lead-identity/evidence.json"):
        path = directory / name
        if path.resolve() != path or not path.is_file():
            continue
        basis = read_json(path)
        if (isinstance(basis, dict) and basis.get("sha256") == KARA_SHA and basis.get("input") == str(source)
                and basis.get("sampleRate") == 44100 and basis.get("samples") == frames
                and basis.get("stemSha256") == hashes):
            return True
    return False


def valid_receipt(doc, hashes, frames):
    if (
        not isinstance(doc, dict)
        or doc.get("version") != VERSION
        or doc.get("modelSha256") != MODEL_SHA
        or doc.get("configSha256") != CONFIG_SHA
        or doc.get("engineRevision") != ENGINE_REVISION
        or doc.get("inputSha256") != hashes["vocals"]
        or doc.get("stemSha256") != hashes
    ):
        return False
    if (
        doc.get("sampleRate") != 44100
        or doc.get("sourceFrames") != frames
        or type(doc.get("durationSeconds")) not in (int, float)
        or not math.isfinite(doc["durationSeconds"])
        or abs(doc["durationSeconds"] - frames / 44100) > 0.00001
        or type(doc.get("windows")) is not int
        or not 0 <= doc["windows"] <= 10000
    ):
        return False
    for key in ("covered", "intervals"):
        spans = doc.get(key)
        if not isinstance(spans, list) or len(spans) > 10000:
            return False
        last = -1.0
        for span in spans:
            if (
                not isinstance(span, (tuple, list))
                or len(span) != 2
                or any(
                    type(t) not in (int, float) or not math.isfinite(t) for t in span
                )
            ):
                return False
            lo, hi = span
            if lo < 0 or lo < last or hi <= lo or hi > doc["durationSeconds"] + 0.00001:
                return False
            last = hi
    return all(
        any(a <= lo and hi <= b for a, b in doc["covered"])
        for lo, hi in doc["intervals"]
    )


def attach(directory, project, request, status):
    if (
        request.get("vocal_crosscheck") is not True
        or project.get("source", {}).get("kind") != "audio"
    ):
        return project
    from .game import run_helper
    import soundfile as sf

    status.check_cancelled()
    field = {"version": VERSION, "status": "unavailable"}
    try:
        directory = Path(directory).resolve()
        if runtime_health()["ready"]:
            status.update(
                99,
                "separator-crosscheck",
                "正在用两种本机分离器核对人声归属分歧；不改写音符。",
            )
            inputs = job_stems(directory)
            hashes = stem_hashes(inputs)
            info = {role: sf.info(p) for role, p in inputs.items()}
            frames = info["vocals"].frames
            if any((s.samplerate, s.channels, s.frames) != (44100, 2, frames) for s in info.values()):
                raise ValueError("Primary output clock is not the original vocal clock")
            if not primary_receipt_matches(directory, inputs["vocals"], hashes, frames):
                raise ValueError("No primary separation receipt matches all three role-labelled streams")
            folder = directory / "separator-crosscheck"
            folder.mkdir(exist_ok=True)
            receipt = folder / "result.json"
            if receipt.exists():
                raise ValueError("Do not accept an old or replaced separator receipt")
            command = [
                str(config.MODELS_DIR / "melband-roformer/.venv/bin/python"),
                "-m",
                "server.separator_conflict_runner",
                str(directory),
                str(config.MODELS_DIR),
                json.dumps(hashes, separators=(",", ":")),
            ]
            run_helper(
                command,
                folder / "run.log",
                status,
                timeout=max(150, int(3 * frames / 44100 + 60)),
            )
            result = read_json(receipt)
            if not valid_receipt(result, hashes, frames) or stem_hashes(inputs) != hashes:
                raise ValueError("Invalid or stale second-separator receipt")
            field = {
                **field,
                "status": "checked",
                "durationSeconds": result["durationSeconds"],
                "windows": result["windows"],
                "sourceVocalSha256": hashes["vocals"],
                **({"uploadSha256": request["uploadSha256"]} if request.get("uploadSha256") else {}),
                "covered": result["covered"],
                "intervals": result["intervals"],
            }
    except Cancelled:
        raise
    except Exception:
        logging.exception(
            "Optional second separator unavailable; keeping original score"
        )
        field["status"] = "failed"
    status.check_cancelled()
    source = project["source"]
    analysis = source.get("analysis") or {}
    return {**project, "source": {**source, "analysis": {**analysis, FIELD: field}}}
