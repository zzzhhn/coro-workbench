"""Private, per-score listening notes. A press never writes a project or an analysis job."""
from __future__ import annotations

import re
from pathlib import Path
from threading import Lock
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .storage import atomic_json, read_json


Identifier = Annotated[str, Field(min_length=1, max_length=512)]
Position = Annotated[float, Field(ge=0, le=1_000_000)]
Stamp = Annotated[int, Field(gt=0, le=9_007_199_254_740_991)]


class _Record(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid', allow_inf_nan=False)


class Point(_Record):
    section: Literal['S', 'A', 'T', 'M', 'B', 'O', 'V']
    partIds: list[Identifier] = Field(min_length=1, max_length=100)
    noteId: Identifier | None = None
    beat: Position
    bar: int = Field(ge=1)
    beatInBar: float = Field(ge=1)
    sourceBar: int | None = Field(ge=1)
    referenceBar: int | None = Field(ge=1)
    sourceSeconds: Position | None
    scoreSeconds: Position
    start: Position = Field(alias='from')
    to: Position
    audible: list[Identifier] = Field(max_length=256)
    playing: bool
    tempo: float = Field(gt=0)
    memo: str = Field(max_length=800)

    @model_validator(mode='after')
    def contains_point(self):
        if not self.start <= self.beat < self.to:
            raise ValueError('复听区间未包含标记位置。')
        return self


class Change(_Record):
    id: str = Field(pattern=r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    created: Stamp
    updated: Stamp
    point: Point | None


def listening_router(directory: Path) -> APIRouter:
    router = APIRouter(prefix='/api/listening')
    folder = directory / 'listening'
    lock = Lock()

    def load(key: str):
        if not re.fullmatch('[a-f0-9]{64}', key):
            raise HTTPException(404, '听评版本无效。')
        path = folder / (key + '.json')
        if folder.is_symlink() or path.is_symlink():
            raise HTTPException(409, '请检查本机听评目录。')
        if not path.exists():
            return path, {'version': 1, 'score': key, 'changes': []}
        try:
            data = read_json(path)
            if data['version'] != 1 or data['score'] != key or not isinstance(data['changes'], list):
                raise ValueError
            for row in data['changes']:
                Change.model_validate(row)
            return path, data
        except (ValueError, KeyError, TypeError, OSError) as error:
            raise HTTPException(409, '原有听评无法读取，已保留原文件。') from error

    @router.get('/{key}')
    def get_marks(key: str):
        return load(key)[1]

    @router.post('/{key}')
    def save_mark(key: str, change: Change):
        if change.updated < change.created:
            raise HTTPException(422, '标记时间无效。')
        # A single engine owns this directory. Serialize the short read/replace
        # so a chord, a retry and a delayed edit cannot clobber one another.
        with lock:
            path, data = load(key)
            rows = data['changes']
            record = change.model_dump(by_alias=True, exclude_unset=True)
            for i, previous in enumerate(rows):
                if previous['id'] != change.id:
                    continue
                if (previous['updated'] > change.updated or
                        previous['updated'] == change.updated and (previous['point'] is None or change.point is not None)):
                    return previous
                rows[i] = record
                break
            else:
                if len(rows) >= 4096:
                    raise HTTPException(409, '本机标记已满，请导出听评。')
                rows.append(record)
            folder.mkdir(parents=True, mode=0o700, exist_ok=True)
            atomic_json(path, data)
        return record

    return router
