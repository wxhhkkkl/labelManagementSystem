"""时间口径转换。

数据库统一存 UTC naive（见 data-model.md），接口按契约输出 ISO 8601 UTC。
展示/导出给用户看的北京时间、以及前端传入的带时区筛选值，都在这里换算。
"""

from datetime import UTC, datetime, timedelta, timezone

BEIJING = timezone(timedelta(hours=8), "Asia/Shanghai")


def as_naive_utc(value: datetime | None) -> datetime | None:
    """把带时区的筛选入参归一成 UTC naive，供数据库 DATETIME 列比较。

    无时区的入参按契约视为 UTC，保持原样。
    """
    if value is None or value.tzinfo is None:
        return value
    return value.astimezone(UTC).replace(tzinfo=None)


def to_beijing(value: datetime) -> datetime:
    """UTC naive -> 北京时间，用于导出文件等直接展示给用户的场合。"""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(BEIJING)
