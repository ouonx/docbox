"""Office / WPS / LibreOffice 转换引擎链（v0.7 P0-3）。

- 引擎检测：读注册表 ProgID → CLSID → LocalServer32，确认可执行文件存在；LibreOffice 按路径查找。
- 调用：每次 COM 转换都在独立子进程（本程序的 `com-worker` 子命令）中执行，父进程负责超时与进程清理：
  子进程把“自己启动的 Office/WPS 进程 PID”写入 pid 文件，超时或失败时父进程只结束这些 PID，
  不影响用户在转换前已经打开的 Office 窗口。
- 不改原文件：先把源文件复制到临时目录，再以只读方式打开副本；不弹窗、禁用宏、给加密文档传入空密码使其直接失败。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import progress

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

# 引擎 ID → (显示名, ProgID, 进程映像名)
COM_ENGINES: dict[str, tuple[str, str, str]] = {
    "word": ("Microsoft Word", "Word.Application", "WINWORD.EXE"),
    "excel": ("Microsoft Excel", "Excel.Application", "EXCEL.EXE"),
    "powerpoint": ("Microsoft PowerPoint", "PowerPoint.Application", "POWERPNT.EXE"),
    "wps-writer": ("WPS 文字", "KWPS.Application", "wps.exe"),
    "wps-spreadsheet": ("WPS 表格", "KET.Application", "et.exe"),
    "wps-presentation": ("WPS 演示", "KWPP.Application", "wpp.exe"),
}
ENGINE_LABELS = {key: value[0] for key, value in COM_ENGINES.items()} | {"libreoffice": "LibreOffice", "builtin": "DocBox 内置引擎"}
# 阶段文字里用的短名（“正在启动 Word…”）
SHORT_LABELS = {"word": "Word", "excel": "Excel", "powerpoint": "PowerPoint", "wps-writer": "WPS 文字", "wps-spreadsheet": "WPS 表格", "wps-presentation": "WPS 演示", "libreoffice": "LibreOffice"}
FIRST_START_HINT = "{name} 首次启动可能需要 15–50 秒，请稍候"


def _wait_process(process: subprocess.Popen, timeout: float, on_tick=None) -> str:
    """等待子进程结束，期间每 0.3 秒检查取消与超时。返回 "done" | "timeout" | "cancelled"（后两者已结束该子进程）。"""
    deadline = time.monotonic() + timeout
    while True:
        try:
            process.wait(timeout=0.3)
            return "done"
        except subprocess.TimeoutExpired:
            pass
        if progress.cancel_requested():
            _kill_pids({process.pid})
            process.wait()
            return "cancelled"
        if time.monotonic() > deadline:
            _kill_pids({process.pid})
            process.wait()
            return "timeout"
        if on_tick:
            on_tick()

CATEGORY_BY_EXTENSION = {
    ".doc": "documents", ".docx": "documents",
    ".xls": "spreadsheets", ".xlsx": "spreadsheets", ".csv": "spreadsheets",
    ".ppt": "presentations", ".pptx": "presentations",
}
# 每类的默认优先级：Office → WPS → LibreOffice（→ 内置回退，见 BUILTIN_EXTENSIONS）
CATEGORY_CHAIN = {
    "documents": ["word", "wps-writer", "libreoffice"],
    "spreadsheets": ["excel", "wps-spreadsheet", "libreoffice"],
    "presentations": ["powerpoint", "wps-presentation", "libreoffice"],
}
# 偏好值（设置页手动指定）→ 该类对应的引擎
PREFERENCE_ENGINE = {
    "documents": {"office": "word", "wps": "wps-writer", "libreoffice": "libreoffice", "builtin": "builtin"},
    "spreadsheets": {"office": "excel", "wps": "wps-spreadsheet", "libreoffice": "libreoffice", "builtin": "builtin"},
    "presentations": {"office": "powerpoint", "wps": "wps-presentation", "libreoffice": "libreoffice"},
}
BUILTIN_EXTENSIONS = {".docx", ".xlsx", ".csv"}
LEGACY_EXTENSIONS = {".doc", ".xls", ".ppt"}

NOTICE_TEXT = {
    "simple-docx": "简易版式：未检测到 Office/WPS，复杂排版、页眉页脚、文本框可能有偏差。安装 Microsoft Office 或 WPS 后重新转换可获得完整效果。",
    "simple-sheet": "简易表格：图表、条件格式、打印区域不保留。安装 Microsoft Office 或 WPS 后重新转换可获得完整效果。",
    "ppt-no-engine": "需要 Microsoft Office 或 WPS：PPT/PPTX 无法用内置引擎转换。",
    "legacy-no-engine": "旧格式需要 Office、WPS 或 LibreOffice：DOC/XLS/PPT 无法用内置引擎转换。",
}


class UnsupportedWithoutEngine(RuntimeError):
    """没有可用引擎且内置引擎不支持（PPT/PPTX、旧格式）。消息以 UNSUPPORTED: 开头，供前端识别为“已跳过”。"""

    def __init__(self, code: str):
        self.code = code
        super().__init__(f"UNSUPPORTED:{code}:{NOTICE_TEXT[code]}")


# ---------------------------------------------------------------------------
# 检测
# ---------------------------------------------------------------------------
def _disabled_engines() -> set[str]:
    raw = os.environ.get("FNT_DISABLE_ENGINES", "")
    values = {item.strip().lower() for item in raw.split(",") if item.strip()}
    if "all" in values:
        return set(COM_ENGINES) | {"libreoffice"}
    if "office" in values:
        values |= {"word", "excel", "powerpoint"}
    if "wps" in values:
        values |= {"wps-writer", "wps-spreadsheet", "wps-presentation"}
    return values


def _registry_views() -> list[int]:
    """64 位与 32 位注册表视图。转换器是 64 位程序，默认只看 64 位视图；32 位 Office/WPS 的 CLSID 只登记在
    WOW6432Node（32 位视图）里，必须两边都查，否则装了 32 位 Office 的电脑会显示“未检测到”。"""
    import winreg

    return [winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY]


def _read_default(root, subkey: str, view: int) -> str | None:
    import winreg

    try:
        with winreg.OpenKey(root, subkey, 0, winreg.KEY_READ | view) as key:
            value = winreg.QueryValue(key, None)
    except OSError:
        return None
    return value.strip() if isinstance(value, str) and value.strip() else None


def _executable_from_command(command: str) -> str:
    command = command.strip()
    if command.startswith('"'):
        executable = command[1:].split('"', 1)[0]
    else:
        end = command.lower().find(".exe")
        executable = command[: end + 4] if end >= 0 else command.split(" ", 1)[0]
    return os.path.expandvars(executable)


def _com_registration(prog_id: str) -> tuple[bool, str | None]:
    """返回 (ProgID 是否登记, LocalServer32 指向且确实存在的可执行文件)。两个注册表视图都查。"""
    if os.name != "nt":
        return False, None
    import winreg

    registered = False
    candidates: list[str] = []
    for view in _registry_views():
        clsid = _read_default(winreg.HKEY_CLASSES_ROOT, f"{prog_id}\\CLSID", view)
        if not clsid:
            continue
        registered = True
        for lookup_view in _registry_views():
            command = _read_default(winreg.HKEY_CLASSES_ROOT, f"CLSID\\{clsid}\\LocalServer32", lookup_view)
            if command:
                candidates.append(_executable_from_command(command))
    for executable in candidates:
        if Path(executable).is_file():
            return True, executable
    return registered, None


def _com_server_path(prog_id: str) -> str | None:
    return _com_registration(prog_id)[1]


def _installed_executable(image: str) -> str | None:
    """不经 COM、直接找程序本体（App Paths、即点即用安装目录），用于区分“没装”和“装了但调用接口没登记”。"""
    if os.name != "nt":
        return None
    import winreg

    candidates: list[str] = []
    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        for view in _registry_views():
            value = _read_default(root, f"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{image}", view)
            if value:
                candidates.append(os.path.expandvars(value.strip('"')))
    if image.upper() in {"WINWORD.EXE", "EXCEL.EXE", "POWERPNT.EXE"}:
        for view in _registry_views():
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Office\ClickToRun\Configuration", 0, winreg.KEY_READ | view) as key:
                    root_path = winreg.QueryValueEx(key, "InstallationPath")[0]
            except OSError:
                continue
            candidates.append(str(Path(root_path) / "root" / "Office16" / image))
    return next((path for path in candidates if Path(path).is_file()), None)


MS_OFFICE_IMAGES = {"winword.exe", "excel.exe", "powerpnt.exe"}


def _belongs_to(path: str, image: str) -> bool:
    """登记的程序是否真是这个引擎。Office 必须正是 WINWORD/EXCEL/POWERPNT；
    WPS 不同版本的启动器文件名不一（wps.exe、wpsoffice.exe、ksolaunch.exe…），只要求不是 Microsoft Office 的程序。"""
    name = Path(path).name.lower()
    if image.lower() in MS_OFFICE_IMAGES:
        return name == image.lower()
    return name not in MS_OFFICE_IMAGES


def _probe_com_engine(prog_id: str, image: str) -> dict[str, object]:
    """检测一个 COM 引擎。problem：
    - None：可用
    - "com-other"：ProgID 指向别的程序（常见：装 WPS 时勾了“兼容 Office”，Word.Application 指向 wps.exe）
    - "com-missing"：程序装了，但调用接口没登记或登记的路径不存在（需修复 Office/WPS）
    - "not-installed"：没装
    """
    registered, server = _com_registration(prog_id)
    if server and _belongs_to(server, image):
        return {"available": True, "path": server, "problem": None}
    installed = _installed_executable(image)
    if server:
        return {"available": False, "path": None, "problem": "com-other", "registeredTo": server, "installedAt": installed}
    if installed or registered:
        return {"available": False, "path": None, "problem": "com-missing", "installedAt": installed}
    return {"available": False, "path": None, "problem": "not-installed"}


def find_libreoffice() -> Path | None:
    configured = os.environ.get("FNT_LIBREOFFICE_PATH")
    candidates = [
        Path(configured) if configured else None,
        Path(r"C:\Program Files\LibreOffice\program\soffice.exe"),
        Path(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
    ]
    command = shutil.which("soffice") or shutil.which("libreoffice")
    if command:
        candidates.insert(1, Path(command))
    return next((candidate for candidate in candidates if candidate and candidate.is_file()), None)


def detect_engines() -> dict[str, dict[str, object]]:
    disabled = _disabled_engines()
    engines: dict[str, dict[str, object]] = {}
    for engine_id, (label, prog_id, image) in COM_ENGINES.items():
        if engine_id in disabled:
            engines[engine_id] = {"label": label, "available": False, "path": None, "disabled": True, "problem": None}
            continue
        try:
            probe = _probe_com_engine(prog_id, image)
        except Exception as error:  # 检测某一个引擎出错不影响其他引擎
            probe = {"available": False, "path": None, "problem": "com-missing", "detail": str(error)}
        engines[engine_id] = {"label": label, "disabled": False, **probe}
    libreoffice = None if "libreoffice" in disabled else find_libreoffice()
    engines["libreoffice"] = {"label": "LibreOffice", "available": bool(libreoffice), "path": str(libreoffice) if libreoffice else None, "disabled": "libreoffice" in disabled, "problem": None if libreoffice or "libreoffice" in disabled else "not-installed"}
    return engines


def engine_status() -> dict[str, object]:
    engines = detect_engines()
    support = {}
    for category, chain in CATEGORY_CHAIN.items():
        available = [engine for engine in chain if engines[engine]["available"]]
        support[category] = {"engines": available, "builtin": category != "presentations"}
    return {
        "engines": engines,
        "categories": support,
        "libreoffice": engines["libreoffice"]["path"],
        "detectedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def _preference(category: str) -> str:
    value = os.environ.get(f"FNT_ENGINE_{category.upper()}", "auto").strip().lower()
    return value if value in PREFERENCE_ENGINE[category] or value == "auto" else "auto"


def engine_chain(extension: str, engines: dict[str, dict[str, object]] | None = None) -> list[str]:
    """按默认优先级（及设置中的手动指定）返回可用引擎列表；内置回退以 "builtin" 表示。"""
    extension = extension.lower()
    category = CATEGORY_BY_EXTENSION[extension]
    engines = engines or detect_engines()
    chain = [engine for engine in CATEGORY_CHAIN[category] if engines[engine]["available"]]
    preferred = _preference(category)
    if preferred != "auto":
        engine = PREFERENCE_ENGINE[category][preferred]
        if engine == "builtin":
            chain = []
        elif engine in chain:
            chain.remove(engine)
            chain.insert(0, engine)
    if extension in BUILTIN_EXTENSIONS:
        chain.append("builtin")
    return chain


# ---------------------------------------------------------------------------
# 进程工具
# ---------------------------------------------------------------------------
def _pids_by_image(image: str) -> set[int]:
    try:
        output = subprocess.run(["tasklist", "/FO", "CSV", "/NH", "/FI", f"IMAGENAME eq {image}"], capture_output=True, text=True, timeout=15, creationflags=CREATE_NO_WINDOW).stdout
    except (OSError, subprocess.SubprocessError):
        return set()
    pids = set()
    for line in output.splitlines():
        parts = [part.strip('"') for part in line.split('","')]
        if len(parts) >= 2 and parts[0].lower() == image.lower():
            try:
                pids.add(int(parts[1].strip('"')))
            except ValueError:
                pass
    return pids


def _kill_pids(pids: set[int]) -> None:
    for pid in pids:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True, timeout=15, creationflags=CREATE_NO_WINDOW)


def _self_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable]
    return [sys.executable, str(Path(__file__).with_name("converter.py"))]


def _timeout_for(source: Path) -> float:
    base = float(os.environ.get("FNT_OFFICE_TIMEOUT_SECONDS", "180"))
    # 每 MB 额外给 6 秒，上限 15 分钟
    return min(900.0, base + source.stat().st_size / (1024 * 1024) * 6)


# ---------------------------------------------------------------------------
# 对外：用指定引擎把 Office/CSV 文件转成 PDF
# ---------------------------------------------------------------------------
def convert_with_engine(engine: str, source: Path, destination: Path, temp_root: Path) -> None:
    temp_root = temp_root.resolve()
    if engine == "libreoffice":
        _convert_libreoffice(source, destination, temp_root)
        return
    image = COM_ENGINES[engine][2]
    work = temp_root / f"com-{engine}"
    work.mkdir(parents=True, exist_ok=True)
    # 复制副本：原文件不会被打开、锁定或修改，也不会在原目录生成 ~$ 锁文件
    copy = work / f"input{source.suffix.lower()}"
    shutil.copyfile(source, copy)
    output = work / "output.pdf"
    pid_file = work / "pids.json"
    command = _self_command() + ["com-worker", "--engine", engine, "--source", str(copy), "--destination", str(output), "--pid-file", str(pid_file)]
    timeout = _timeout_for(source)
    name = SHORT_LABELS[engine]
    progress.check_cancel()
    before_launch = _pids_by_image(image)
    progress.report("office-start", f"正在启动 {name}…", hint=FIRST_START_HINT.format(name=name))
    # stdout/stderr 写入文件而非管道：轮询等待期间不读管道，避免子进程输出多时阻塞
    stderr_path = work / "worker-stderr.txt"
    with open(stderr_path, "w", encoding="utf-8", errors="replace") as stderr_file:
        process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=stderr_file, creationflags=CREATE_NO_WINDOW)
        stage = {"value": "start"}

        def tick() -> None:
            # pid 文件出现 = Office 已启动（或连上了已打开的实例），进入打开/导出阶段
            if stage["value"] == "start" and pid_file.exists():
                stage["value"] = "convert"
                progress.report("office-convert", f"正在用 {name} 转换…")

        outcome = _wait_process(process, timeout, tick)
    stderr = stderr_path.read_text(encoding="utf-8", errors="replace") if stderr_path.exists() else ""
    timed_out = outcome == "timeout"
    started = _read_pids(pid_file)
    if not started and outcome != "done" and not _pid_file_valid(pid_file):
        # 子进程在写 pid 文件前就被结束（Office 还在启动）：结束这段时间里新出现的同名进程
        started = _pids_by_image(image) - before_launch
    if started:
        # 正常结束时 Quit 已发出，给 Office 一点时间自行退出，再强制清理残留；超时/取消时直接结束
        deadline = time.time() + (8 if outcome == "done" else 1)
        while time.time() < deadline and started & _pids_by_image(image):
            time.sleep(0.3)
        leftover = started & _pids_by_image(image)
        if leftover:
            _kill_pids(leftover)
    if outcome == "cancelled":
        raise progress.ConversionCancelled()
    label = ENGINE_LABELS[engine]
    if timed_out:
        raise RuntimeError(f"{label} 转换超时（{int(timeout)} 秒），已结束其进程")
    if process.returncode != 0 or not output.is_file() or output.stat().st_size == 0:
        detail = (stderr or "").strip().splitlines()
        raise RuntimeError(f"{label} 转换失败：{detail[-1] if detail else '未生成 PDF'}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(output, destination)


def _pid_file_valid(path: Path) -> bool:
    try:
        json.loads(path.read_text(encoding="utf-8"))
        return True
    except (OSError, ValueError):
        return False


def _read_pids(path: Path) -> set[int]:
    try:
        return {int(value) for value in json.loads(path.read_text(encoding="utf-8"))}
    except (OSError, ValueError, TypeError):
        return set()


def _convert_libreoffice(source: Path, destination: Path, temp_root: Path) -> None:
    executable = find_libreoffice()
    if not executable:
        raise RuntimeError("未检测到 LibreOffice")
    work = temp_root / "libreoffice"
    output_dir = work / "output"
    profile_dir = work / "profile"
    output_dir.mkdir(parents=True, exist_ok=True)
    copy = work / f"input{source.suffix.lower()}"
    shutil.copyfile(source, copy)
    command = [str(executable), "--headless", "--nologo", "--nodefault", "--nolockcheck", "--norestore", f"-env:UserInstallation={profile_dir.as_uri()}", "--convert-to", "pdf", "--outdir", str(output_dir), str(copy)]
    timeout = _timeout_for(source)
    progress.check_cancel()
    progress.report("office-start", "正在启动 LibreOffice…", hint=FIRST_START_HINT.format(name="LibreOffice"))
    log_path = work / "soffice-output.txt"
    with open(log_path, "w", encoding="utf-8", errors="replace") as log_file:
        process = subprocess.Popen(command, stdout=log_file, stderr=subprocess.STDOUT, creationflags=CREATE_NO_WINDOW)
        outcome = _wait_process(process, timeout)
    stdout = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
    stderr = ""
    if outcome == "cancelled":
        raise progress.ConversionCancelled()
    if outcome == "timeout":
        raise RuntimeError(f"LibreOffice 转换超时（{int(timeout)} 秒），已结束其进程")
    generated = output_dir / "input.pdf"
    if process.returncode != 0 or not generated.is_file():
        detail = (stderr or stdout).strip()
        raise RuntimeError(f"LibreOffice 转换失败：{detail or source.name}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(generated, destination)


# ---------------------------------------------------------------------------
# 子进程：真正的 COM 调用（converter.py com-worker）
# ---------------------------------------------------------------------------
def com_worker(engine: str, source: Path, destination: Path, pid_file: Path) -> None:
    import pythoncom
    import win32com.client

    label, prog_id, image = COM_ENGINES[engine]
    before = _pids_by_image(image)
    pythoncom.CoInitialize()
    app = None
    document = None
    started: set[int] = set()
    restore: dict[str, object] = {}
    try:
        app = win32com.client.DispatchEx(prog_id)
        started = _pids_by_image(image) - before
        # 原子写入：父进程看到 pid 文件时内容一定完整（取消/超时时据此只结束本次启动的进程）
        temp_pid = pid_file.with_suffix(".tmp")
        temp_pid.write_text(json.dumps(sorted(started)), encoding="utf-8")
        os.replace(temp_pid, pid_file)
        # 若没有启动新进程，说明连接到了用户已打开的实例：不隐藏其窗口、不退出它，只临时关闭提示并在结束时恢复
        ours = bool(started)

        def setting(name: str, value) -> None:
            if not ours:
                try:
                    restore.setdefault(name, getattr(app, name))
                except Exception:
                    return
            _try_set(app, name, value)

        path = str(source.resolve())
        target = str(destination.resolve())
        if engine in {"word", "wps-writer"}:
            if ours:
                setting("Visible", False)
                setting("ScreenUpdating", False)
            setting("DisplayAlerts", 0)  # wdAlertsNone
            setting("AutomationSecurity", 3)  # msoAutomationSecurityForceDisable：禁用宏
            document = app.Documents.Open(path, ConfirmConversions=False, ReadOnly=True, AddToRecentFiles=False, PasswordDocument="DocBox-no-password", Revert=False, Visible=False)
            try:
                document.ExportAsFixedFormat(OutputFileName=target, ExportFormat=17, OpenAfterExport=False, OptimizeFor=0)  # wdExportFormatPDF
            except Exception:
                document.SaveAs2(target, 17)
            document.Close(0)  # wdDoNotSaveChanges
            document = None
        elif engine in {"excel", "wps-spreadsheet"}:
            if ours:
                setting("Visible", False)
                setting("ScreenUpdating", False)
            setting("DisplayAlerts", False)
            setting("AskToUpdateLinks", False)
            setting("EnableEvents", False)
            setting("AutomationSecurity", 3)
            if source.suffix.lower() == ".csv":
                document = app.Workbooks.Open(path, UpdateLinks=0, ReadOnly=True, AddToMru=False, Local=True)
                # CSV 没有列宽信息：自动调整列宽，避免日期、长数字显示成 ####（只作用于临时副本）
                for sheet in document.Worksheets:
                    try:
                        sheet.UsedRange.Columns.AutoFit()
                    except Exception:
                        pass
            else:
                document = app.Workbooks.Open(path, UpdateLinks=0, ReadOnly=True, Password="DocBox-no-password", IgnoreReadOnlyRecommended=True, AddToMru=False)
            document.ExportAsFixedFormat(0, target)  # xlTypePDF
            document.Close(False)
            document = None
        else:  # powerpoint / wps-presentation
            setting("DisplayAlerts", 1)  # ppAlertsNone
            # 文件名后加 "::密码" 可让加密演示文稿直接报错而不是弹出密码框；未加密文件忽略该密码
            document = app.Presentations.Open(f"{path}::DocBox-no-password", ReadOnly=True, Untitled=False, WithWindow=False)
            document.SaveAs(target, 32)  # ppSaveAsPDF
            document.Close()
            document = None
    finally:
        if document is not None:
            try:
                document.Close(0) if engine in {"word", "wps-writer"} else document.Close(False) if engine in {"excel", "wps-spreadsheet"} else document.Close()
            except Exception:
                pass
        if app is not None:
            if started:
                try:
                    app.Quit()
                except Exception:
                    pass
            else:
                for name, value in restore.items():
                    _try_set(app, name, value)
        app = None
        pythoncom.CoUninitialize()
    if not destination.is_file():
        raise RuntimeError(f"{label} 未生成 PDF")


def _try_set(app, name: str, value) -> None:
    try:
        setattr(app, name, value)
    except Exception:
        pass
