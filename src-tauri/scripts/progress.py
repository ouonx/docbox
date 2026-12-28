"""任务进度与取消（v0.7.1 §13 第 1、5 项）。

进度事件：环境变量 DOCBOX_PROGRESS=1 时，向 stdout 逐行输出

    @@progress {"stage": ..., "label": ..., "hint"?: ..., "page"?: n, "total"?: n, "percent"?: 0-100}

（JSON 用 ASCII 转义，避免控制台编码问题；最后一行结果 JSON 不受影响）。Rust 端解析后以 Tauri 事件
`convert-progress` 转发给界面，字段说明见 lib.rs `ProgressEvent`。

取消：环境变量 DOCBOX_CANCEL_FILE 指向一个文件路径；该文件出现即表示用户请求取消。
各处理循环在“当前页结束后”调用 check_cancel()，抛出 ConversionCancelled，由 converter.main() 删除不完整输出，
进程以退出码 3、stderr 输出 CANCELLED 结束。
"""
from __future__ import annotations

import json
import os
import sys
import time

CANCEL_EXIT_CODE = 3


class ConversionCancelled(BaseException):
    """继承 BaseException：不会被各处 `except Exception`（如引擎链回退）吞掉。"""

    def __init__(self) -> None:
        super().__init__("CANCELLED")


def _enabled() -> bool:
    return os.environ.get("DOCBOX_PROGRESS") == "1"


def cancel_requested() -> bool:
    path = os.environ.get("DOCBOX_CANCEL_FILE")
    return bool(path) and os.path.exists(path)


def check_cancel() -> None:
    if cancel_requested():
        raise ConversionCancelled()


_last_emit = 0.0
_last_key: tuple | None = None


def report(stage: str, label: str, *, page: int | None = None, total: int | None = None, percent: float | None = None, hint: str | None = None) -> None:
    """输出一条进度事件。同一阶段的页进度最多每 0.15 秒一条（首末页总会输出）。"""
    global _last_emit, _last_key
    if not _enabled():
        return
    if percent is None and page is not None and total:
        percent = max(0.0, min(100.0, (page - 1) / total * 100))
    now = time.monotonic()
    key = (stage, label if page is None else None)
    boundary = page is None or page in (1, total)
    if not boundary and key == _last_key and now - _last_emit < 0.15:
        return
    _last_emit, _last_key = now, key
    payload: dict[str, object] = {"stage": stage, "label": label}
    if hint:
        payload["hint"] = hint
    if page is not None:
        payload["page"] = page
    if total is not None:
        payload["total"] = total
    if percent is not None:
        payload["percent"] = round(percent, 1)
    try:
        sys.stdout.write("@@progress " + json.dumps(payload) + "\n")
        sys.stdout.flush()
    except (OSError, ValueError):
        pass


def page(label: str, number: int, total: int, stage: str = "page") -> None:
    """第 number 页开始处理前调用：先检查取消（上一页已完成），再报告“label 第 n / N 页”。"""
    check_cancel()
    report(stage, f"{label} {number}/{total} 页", page=number, total=total)
