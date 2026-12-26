"""工位端打印接口（FR-039 ~ FR-046，契约：contracts/workstation-api.md）。

安全边界：业务数据一律经此获取，工位软件 MUST NOT 直接访问数据库（FR-076）。
工位标识来自请求，但**归属校验在服务端**——不能靠客户端自报。
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import ClientIp, CurrentUser
from app.core.errors import ApiError, ErrorCode
from app.core.machine import check_bound_machine
from app.models.user import User
from app.models.workstation import Workstation
from app.models.allocation_order import AllocationOrder
from app.models.template import Template, TemplateVersion
from app.services.template_resolver import dynamic_fields_for
from app.schemas.printing import (
    AcceptedPrintOut,
    DispatchRequest,
    ConfirmRequest,
    ConfirmResponse,
    PrintableCodeOut,
    PrintableCodePage,
    PrintRequest,
    PrintResponse,
    RejectedPrintOut,
)
from app.services import audit, printing

router = APIRouter(
    prefix="/workstation", tags=["workstation"], dependencies=[Depends(check_bound_machine)]
)

DbSession = Annotated[Session, Depends(get_db)]


def _workstation_for(db: Session, user: User, workstation_id: int) -> Workstation:
    """取工位并校验归属。非总部用户只能操作本公司的工位。"""
    workstation = db.get(Workstation, workstation_id)
    if workstation is None:
        raise ApiError(ErrorCode.NOT_FOUND, "工位不存在")
    if user.role != "hq_admin" and workstation.company_id != user.company_id:
        raise ApiError(ErrorCode.FORBIDDEN_SCOPE, "无权操作其他公司的工位")
    return workstation


@router.get("/codes", response_model=PrintableCodePage)
def list_codes(
    user: CurrentUser,
    db: DbSession,
    workstation_id: int,
    product_id: int,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
):
    """按产品查看本公司"已分配未打印"的码（FR-039）。"""
    workstation = _workstation_for(db, user, workstation_id)
    rows, total = printing.list_printable_codes(
        db,
        company_id=workstation.company_id,
        product_id=product_id,
        page=page,
        page_size=page_size,
    )
    return PrintableCodePage(
        total=total,
        items=[PrintableCodeOut(code_value=c.code_value, product_id=c.product_id) for c in rows],
    )


@router.get("/template")
def current_template(user: CurrentUser, db: DbSession, workstation_id: int, product_id: int):
    """预览下一张待打印码的分配版本；不预占码、不生成日期或流水号。"""
    station = _workstation_for(db, user, workstation_id)
    rows, _ = printing.list_printable_codes(
        db, company_id=station.company_id, product_id=product_id, page=1, page_size=1
    )
    if not rows:
        return None
    code = rows[0]
    order = db.get(AllocationOrder, code.current_allocation_order_id)
    version = db.get(TemplateVersion, order.template_version_id) if order else None
    if version is None:
        raise ApiError(ErrorCode.VALIDATION_ERROR, "待打印码的模板版本不存在")
    template = db.get(Template, version.template_id)
    return {
        "name": template.name, "version_no": version.version_no,
        "elements_json": version.elements_json, "data": dynamic_fields_for(db, code),
    }


@router.get("/codes/{code_value}")
def get_code(code_value: str, user: CurrentUser, db: DbSession, workstation_id: int) -> dict:
    """扫码定位单个码（FR-040）。不可打印时返回对应错误码。"""
    workstation = _workstation_for(db, user, workstation_id)
    code = printing.get_code_for_print(db, code_value=code_value, company_id=workstation.company_id)
    return {"code_value": code.code_value, "product_id": code.product_id, "status": code.status}


@router.post("/print", response_model=PrintResponse, response_model_exclude_none=True)
def start_print(
    payload: PrintRequest, user: CurrentUser, db: DbSession, ip: ClientIp
) -> PrintResponse:
    """预占打印（FR-041 / FR-042 / FR-044）。

    逐码独立处理：部分失败不回滚已接受的部分（FR-049）。
    """
    workstation = _workstation_for(db, user, payload.workstation_id)
    guarded = payload.protocol_version == 2
    if workstation.machine_id and not guarded:
        raise ApiError(ErrorCode.VALIDATION_ERROR, "请升级工位打印软件后再打印")
    if payload.quantity is not None:
        accepted, rejected = printing.preempt_by_quantity(
            db,
            workstation=workstation,
            operator_id=user.id,
            product_id=payload.product_id,
            quantity=payload.quantity,
            guarded=guarded,
        )
    else:
        accepted, rejected = printing.preempt(
            db,
            workstation=workstation,
            operator_id=user.id,
            code_values=payload.code_values,
            guarded=guarded,
        )

    audit.record(
        db,
        operator_id=user.id,
        role=user.role,
        action=audit.AuditAction.PRINT,
        result=audit.AuditResult.SUCCESS if accepted else audit.AuditResult.FAILED,
        company_id=workstation.company_id,
        workstation_id=workstation.id,
        target_type="code",
        ip=ip,
    )
    db.commit()

    return PrintResponse(
        accepted=[AcceptedPrintOut(**vars(item)) for item in accepted],
        rejected=[RejectedPrintOut(**vars(item)) for item in rejected],
    )


@router.post("/print/dispatch")
def dispatch_print(payload: DispatchRequest, user: CurrentUser, db: DbSession) -> dict:
    station = _workstation_for(db, user, payload.workstation_id)
    printing.dispatch(db, workstation=station, job_id=payload.job_id, code_value=payload.code_value)
    db.commit()
    return {"authorized": True}


@router.post("/print/confirm", response_model=ConfirmResponse)
def confirm_print(
    payload: ConfirmRequest, user: CurrentUser, db: DbSession, ip: ClientIp
) -> ConfirmResponse:
    """确认打印结果（FR-045 / FR-046 / FR-050）。

    只有持有该码锁的同一工位才能确认。
    """
    workstation = _workstation_for(db, user, payload.workstation_id)
    confirmed, rejected = printing.confirm(
        db,
        workstation=workstation,
        operator_id=user.id,
        results=[item.model_dump() for item in payload.results],
    )

    audit.record(
        db,
        operator_id=user.id,
        role=user.role,
        action=audit.AuditAction.PRINT,
        result=audit.AuditResult.SUCCESS if confirmed else audit.AuditResult.FAILED,
        company_id=workstation.company_id,
        workstation_id=workstation.id,
        target_type="code",
        ip=ip,
    )
    db.commit()

    return ConfirmResponse(
        confirmed=confirmed, rejected=[RejectedPrintOut(**vars(item)) for item in rejected]
    )
