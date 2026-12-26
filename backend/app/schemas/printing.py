"""工位端打印接口的请求/响应模型（contracts/workstation-api.md）。"""

from pydantic import BaseModel, Field, model_validator

# 单次按数量取码的上限。工位端会分批请求，这里限制的是每批大小，
# 避免一次响应把成百上千份模板拷贝塞进内存。
MAX_PRINT_QUANTITY = 200


class PrintableCodeOut(BaseModel):
    code_value: str
    product_id: int


class PrintableCodePage(BaseModel):
    total: int
    items: list[PrintableCodeOut]
    # 契约明确写出这条，避免下游误以为码是按工位分配的
    screen_scope_note: str = "本公司全部工位共享，码不限定工位"


class PrintRequest(BaseModel):
    protocol_version: int = 1
    workstation_id: int
    # 两种取码方式二选一：指定码值（扫码/精确打印）或按产品取数量（工位批量打印）
    code_values: list[str] | None = None
    product_id: int | None = None
    quantity: int | None = Field(default=None, ge=1, le=MAX_PRINT_QUANTITY)
    printer_name: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def _check_mode(self) -> "PrintRequest":
        by_codes = self.code_values is not None
        by_quantity = self.quantity is not None or self.product_id is not None
        if by_codes and by_quantity:
            raise ValueError("code_values 与 product_id/quantity 只能二选一")
        if by_codes:
            if not self.code_values:
                raise ValueError("code_values 不能为空")
            return self
        if self.product_id is None or self.quantity is None:
            raise ValueError("需提供 code_values，或同时提供 product_id 与 quantity")
        return self


class AcceptedPrintOut(BaseModel):
    job_id: str | None = None
    code_value: str
    template_version_id: int
    elements_json: dict
    data: dict[str, str]


class RejectedPrintOut(BaseModel):
    code_value: str
    error_code: str
    message: str


class PrintResponse(BaseModel):
    accepted: list[AcceptedPrintOut]
    rejected: list[RejectedPrintOut]


class DispatchRequest(BaseModel):
    workstation_id: int
    job_id: str = Field(pattern="^[a-f0-9]{32}$")
    code_value: str = Field(min_length=1, max_length=100)


class ConfirmItem(BaseModel):
    job_id: str | None = Field(default=None, pattern="^[a-f0-9]{32}$")
    code_value: str
    outcome: str = Field(pattern="^(succeeded|failed)$")
    printer_name: str | None = Field(default=None, max_length=255)
    failure_reason: str | None = Field(default=None, max_length=255)


class ConfirmRequest(BaseModel):
    workstation_id: int
    results: list[ConfirmItem] = Field(min_length=1)


class ConfirmResponse(BaseModel):
    confirmed: list[str]
    rejected: list[RejectedPrintOut]
