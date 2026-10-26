"""导入批次的响应模型。"""

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.common import UtcDatetime


class ImportBatchOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    batch_no: str
    code_list_filename: str
    mapping_filename: str
    product_id: int | None = None
    product_names: list[str] = Field(default_factory=list)
    status: str
    total_rows: int | None
    processed_rows: int
    success_count: int
    failure_count: int
    started_at: UtcDatetime | None
    finished_at: UtcDatetime | None
    created_at: UtcDatetime


class ImportCreatedOut(BaseModel):
    batch_id: int
    batch_no: str
    status: str
