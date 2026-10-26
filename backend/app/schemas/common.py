"""分页与通用响应结构（契约：page 从 1 起，响应含 total）。"""

from datetime import UTC, datetime
from typing import Annotated, Generic, TypeVar

from pydantic import BaseModel, Field, PlainSerializer

T = TypeVar("T")


def _serialize_utc(value: datetime) -> str:
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


# 响应里的时间统一输出为带 Z 的 ISO 8601。
# 库里是 naive UTC，若原样序列化，前端 new Date() 会当成本地时间——
# 打印明细曾因此把 UTC 05:16 显示成 05:16（真实北京时间 13:16）。
UtcDatetime = Annotated[
    datetime, PlainSerializer(_serialize_utc, return_type=str, when_used="json")
]


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    page_size: int


class PageParams(BaseModel):
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=200)
