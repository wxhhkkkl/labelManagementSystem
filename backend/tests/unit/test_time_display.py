"""时间存储与展示口径（data-model.md：UTC DATETIME；契约 README：ISO 8601 UTC）。"""

from datetime import datetime, timedelta, timezone

from pydantic import BaseModel

from app.core.timeutil import as_naive_utc, to_beijing
from app.schemas.common import UtcDatetime


class _Payload(BaseModel):
    at: UtcDatetime
    optional: UtcDatetime | None = None


def test_naive_utc_is_serialized_with_z():
    # 库里存的是 naive UTC；接口必须带上时区标记，前端才不会当成本地时间
    payload = _Payload(at=datetime(2026, 10, 26, 5, 16, 9))
    assert payload.model_dump(mode="json") == {
        "at": "2026-10-26T05:16:09Z",
        "optional": None,
    }


def test_aware_datetime_is_converted_to_utc():
    beijing = timezone(timedelta(hours=8))
    payload = _Payload(at=datetime(2026, 10, 26, 13, 16, 9, tzinfo=beijing))
    assert payload.model_dump(mode="json")["at"] == "2026-10-26T05:16:09Z"


def test_filter_input_is_normalized_to_naive_utc():
    beijing = timezone(timedelta(hours=8))
    assert as_naive_utc(datetime(2026, 10, 26, 0, 0, tzinfo=beijing)) == datetime(
        2026, 10, 25, 16, 0
    )
    # 无时区的入参按契约已经是 UTC，保持原样
    assert as_naive_utc(datetime(2026, 10, 26, 0, 0)) == datetime(2026, 10, 26, 0, 0)
    assert as_naive_utc(None) is None


def test_to_beijing_for_exports():
    result = to_beijing(datetime(2026, 10, 26, 5, 16, 9))
    assert result.replace(tzinfo=None) == datetime(2026, 10, 26, 13, 16, 9)
    assert result.utcoffset() == timedelta(hours=8)
