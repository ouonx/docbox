import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from io import BytesIO
from pathlib import Path

from PIL import Image
from pypdf import PdfReader, PdfWriter

import progress
from office_engines import ENGINE_LABELS, UnsupportedWithoutEngine, com_worker, convert_with_engine, engine_chain, engine_status


IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
OFFICE_EXTENSIONS = {".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".csv"}
HTML_EXTENSIONS = {".html", ".htm"}
TEXT_EXTENSIONS = {".txt", ".md", ".markdown"}
MAX_BATCH_BYTES = 2 * 1024 * 1024 * 1024


def temporary_directory() -> tempfile.TemporaryDirectory[str]:
    configured = os.environ.get("FNT_TEMP_PATH")
    return tempfile.TemporaryDirectory(dir=configured or None)


def validate_batch_size(sources: list[Path]) -> None:
    total = 0
    for source in sources:
        if not source.is_file():
            raise ValueError(f"文件不存在：{source}")
        total += source.stat().st_size
        if total > MAX_BATCH_BYTES:
            raise ValueError("一次批量任务的总输入不能超过 2GB")


# ---------------------------------------------------------------------------
# 资源保护：PDF/OCR 逐页处理时检查内存、磁盘和耗时。
# 阈值可用环境变量覆盖：FNT_MAX_TASK_SECONDS、FNT_MIN_FREE_MEMORY_MB、FNT_MIN_FREE_DISK_MB。
# ---------------------------------------------------------------------------
MAX_RENDER_PIXELS = 120_000_000  # 单页位图上限（约 480MB RGBA），超出时自动降低该页 DPI


class ResourceLimitError(RuntimeError):
    pass


def _env_number(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def _available_memory_bytes() -> int | None:
    if os.name != "nt":
        return None
    import ctypes

    class MemoryStatus(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong), ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong), ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

    status = MemoryStatus()
    status.dwLength = ctypes.sizeof(MemoryStatus)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return int(status.ullAvailPhys)


class ResourceGuard:
    """逐页调用 check()；超出限制时抛出带中文原因的 ResourceLimitError。"""

    def __init__(self, label: str, directories: list[Path]):
        import time

        self._time = time
        self.label = label
        self.started = time.monotonic()
        self.max_seconds = _env_number("FNT_MAX_TASK_SECONDS", 2 * 60 * 60)
        self.min_memory = int(_env_number("FNT_MIN_FREE_MEMORY_MB", 300) * 1024 * 1024)
        self.min_disk = int(_env_number("FNT_MIN_FREE_DISK_MB", 200) * 1024 * 1024)
        self.directories: list[Path] = []
        for directory in directories:
            probe = directory
            while not probe.exists() and probe.parent != probe:
                probe = probe.parent
            self.directories.append(probe)

    def check(self, page_number: int | None = None, pending_bytes: int = 0) -> None:
        progress.check_cancel()
        where = f"（处理到第 {page_number} 页）" if page_number else ""
        if self._time.monotonic() - self.started > self.max_seconds:
            limit = f"{int(self.max_seconds // 60)} 分钟" if self.max_seconds >= 120 else f"{int(self.max_seconds)} 秒"
            raise ResourceLimitError(f"{self.label}超过耗时上限 {limit}，已停止{where}。可拆分文件后重试。")
        available = _available_memory_bytes()
        if available is not None and available - pending_bytes < self.min_memory:
            raise ResourceLimitError(f"{self.label}时可用内存不足（剩余约 {available // (1024 * 1024)} MB），已停止{where}。请关闭其他程序或降低 DPI 后重试。")
        for directory in self.directories:
            free = shutil.disk_usage(directory).free
            if free < self.min_disk:
                raise ResourceLimitError(f"{self.label}时磁盘空间不足（{directory} 剩余约 {free // (1024 * 1024)} MB），已停止{where}。")


def _guard_directories(destination: Path | None) -> list[Path]:
    directories = [Path(os.environ.get("FNT_TEMP_PATH") or tempfile.gettempdir())]
    if destination is not None:
        directories.append(destination.parent)
    return directories


# ---------------------------------------------------------------------------
# PDF 渲染：pypdfium2（Apache-2.0 / BSD-3-Clause），替代 PyMuPDF（AGPL）。
# ---------------------------------------------------------------------------
def _open_pdfium(source: Path, password: str | None):
    import pypdfium2 as pdfium

    try:
        return pdfium.PdfDocument(str(source), password=password or None)
    except pdfium.PdfiumError as error:
        if "password" in str(error).lower():
            raise ValueError("PDF 密码不正确" if password else "PDF 已加密，请输入密码") from None
        raise ValueError(f"无法打开 PDF：{source.name}（{error}）") from None


def _render_scale(page, dpi: int) -> float:
    width, height = page.get_size()
    scale = dpi / 72
    pixels = width * scale * height * scale
    if pixels > MAX_RENDER_PIXELS:
        scale *= math.sqrt(MAX_RENDER_PIXELS / pixels)
    return scale


def _compact_for_png(image: Image.Image) -> Image.Image:
    """页面没有彩色时转为单通道灰度，PNG 体积约减半且像素完全一致。"""
    import numpy as np

    pixels = np.asarray(image)
    if pixels.ndim == 3 and (pixels[..., 0] == pixels[..., 1]).all() and (pixels[..., 1] == pixels[..., 2]).all():
        return image.convert("L")
    return image


def _iter_rendered_pages(source: Path, password: str | None, dpi: int, label: str, destination: Path | None = None, page_numbers: list[int] | None = None, progress_label: str | None = "正在处理"):
    """逐页渲染，内存中只保留当前页。产出 (页号, PIL RGB 图像, (宽pt, 高pt))。

    progress_label 不为 None 时，每页开始前报告页进度（“正在识别 3/200 页”）并检查取消。
    """
    document = _open_pdfium(source, password)
    guard = ResourceGuard(label, _guard_directories(destination))
    try:
        numbers = page_numbers or list(range(1, len(document) + 1))
        for position, number in enumerate(numbers, 1):
            if progress_label is not None:
                progress.page(progress_label, position, len(numbers))
            page = document[number - 1]
            try:
                scale = _render_scale(page, dpi)
                width, height = page.get_size()
                guard.check(number, int(width * scale * height * scale * 4))
                bitmap = page.render(scale=scale)
                image = bitmap.to_pil().convert("RGB")
                bitmap.close()
            finally:
                page.close()
            yield number, image, (width, height)
    finally:
        document.close()


def images_to_pdf(sources: list[Path], destination: Path) -> None:
    if not sources:
        raise ValueError("至少需要一张图片")
    images: list[Image.Image] = []
    total_pixels = 0
    try:
        for source in sources:
            with Image.open(source) as opened:
                width, height = opened.size
                pixels = width * height
                if pixels > 50_000_000 or width > 16384 or height > 16384:
                    raise ValueError(f"图片超出限制：{source.name}（最大 50MP / 16384px）")
                total_pixels += pixels
                if total_pixels > 100_000_000:
                    raise ValueError("图片合并任务总计超过 100MP")
                images.append(opened.convert("RGB").copy())
        destination.parent.mkdir(parents=True, exist_ok=True)
        images[0].save(destination, "PDF", save_all=True, append_images=images[1:], resolution=150)
    finally:
        for image in images:
            image.close()


def images_to_scan_pdf(sources: list[Path], destination: Path) -> None:
    from PIL import ImageEnhance, ImageOps

    if not sources:
        raise ValueError("至少需要一张图片")
    images: list[Image.Image] = []
    total_pixels = 0
    try:
        for source in sources:
            with Image.open(source) as opened:
                width, height = opened.size
                pixels = width * height
                if pixels > 50_000_000 or width > 16384 or height > 16384:
                    raise ValueError(f"图片超出限制：{source.name}（最大 50MP / 16384px）")
                total_pixels += pixels
                if total_pixels > 100_000_000:
                    raise ValueError("图片合并任务总计超过 100MP")
                gray = ImageOps.grayscale(opened)
                enhanced = ImageEnhance.Contrast(ImageOps.autocontrast(gray, cutoff=0.2)).enhance(1.12)
                images.append(enhanced.convert("RGB").copy())
        destination.parent.mkdir(parents=True, exist_ok=True)
        images[0].save(destination, "PDF", save_all=True, append_images=images[1:], resolution=150, quality=88)
    finally:
        for image in images:
            image.close()


def _font_path() -> Path:
    windows = Path(os.environ.get("WINDIR", r"C:\Windows"))
    candidates = [
        windows / "Fonts" / "msyh.ttc",
        windows / "Fonts" / "msyh.ttf",
        windows / "Fonts" / "simhei.ttf",
        windows / "Fonts" / "arial.ttf",
    ]
    return next((candidate for candidate in candidates if candidate.is_file()), candidates[-1])


# ---------------------------------------------------------------------------
# 转成 PDF：Office/CSV 走引擎链，文本/HTML/内置回退输出 HTML 交给 WebView2 PrintToPdf（由 Rust 完成打印）。
# ---------------------------------------------------------------------------
QUALITY_NOTICES = {
    "simple-docx": ("简易版式", "warning"),
    "simple-sheet": ("简易表格", "warning"),
    "engine-fallback": ("已改用其他引擎", "info"),
    "pdf-ppt": ("图片型幻灯片", "info"),
    "ocr": ("OCR 识别", "info"),
    "ocr-low-confidence": ("低置信度", "warning"),
    "pdf-word-approx": ("近似还原", "warning"),
    "pdf-word-text-only": ("仅文字", "info"),
    "ocr-skipped": ("已跳过 OCR", "warning"),
    "ocr-dropped": ("可能漏字", "warning"),
    "ocr-split-number": ("数字断行", "warning"),
    "edit-covered": ("原文仍保留", "warning"),
    "edit-font-fallback": ("相近字体", "info"),
    "edit-missing-glyph": ("缺字", "warning"),
    "edit-shape-cover": ("遮盖不删除原内容", "warning"),
}


def notice(code: str, text: str) -> dict[str, str]:
    label, level = QUALITY_NOTICES.get(code, ("提示", "info"))
    return {"code": code, "label": label, "level": level, "text": text}


def prepare_source_pdf(source: Path, destination: Path, work_dir: Path) -> dict[str, object]:
    """把单个文件转成 PDF，或生成待打印的 HTML。

    返回 {"kind": "pdf"|"html", "engine", "engineLabel", "notices", "html"?, "landscape"?}。
    kind 为 html 时，调用方（Rust）用 WebView2 把 html 打印到 destination。
    """
    import html_render
    from office_engines import NOTICE_TEXT

    if not source.is_file():
        raise ValueError(f"文件不存在：{source}")
    extension = source.suffix.lower()
    work_dir.mkdir(parents=True, exist_ok=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    result: dict[str, object] = {"kind": "pdf", "engine": "builtin", "notices": []}
    notices: list[dict[str, str]] = result["notices"]  # type: ignore[assignment]

    def html_result(markup: str, landscape: bool = False) -> dict[str, object]:
        target = work_dir / "render.html"
        target.write_text(markup, encoding="utf-8")
        result.update({"kind": "html", "html": str(target), "landscape": landscape})
        return result

    if extension == ".pdf":
        shutil.copyfile(source, destination)
        result["engine"] = "copy"
    elif extension in IMAGE_EXTENSIONS:
        images_to_pdf([source], destination)
    elif extension in {".md", ".markdown"}:
        result["engine"] = "webview2"
        html_result(html_render.markdown_to_html(source))
    elif extension == ".txt":
        result["engine"] = "webview2"
        html_result(html_render.text_to_html(source))
    elif extension in HTML_EXTENSIONS:
        result.update({"kind": "html", "engine": "webview2", "html": str(source.resolve()), "landscape": False})
    elif extension in OFFICE_EXTENSIONS:
        chain = engine_chain(extension)
        if not chain:
            raise UnsupportedWithoutEngine("ppt-no-engine" if extension in {".ppt", ".pptx"} else "legacy-no-engine")
        failures: list[str] = []
        for engine in chain:
            if engine == "builtin":
                result["engine"] = "builtin"
                if extension == ".docx":
                    markup, warnings = html_render.docx_to_html(source)
                    notices.append(notice("simple-docx", NOTICE_TEXT["simple-docx"]))
                    html_result(markup)
                else:
                    markup, notes, landscape = (html_render.csv_to_html if extension == ".csv" else html_render.xlsx_to_html)(source)
                    text = NOTICE_TEXT["simple-sheet"] + ("" if not notes else " " + "；".join(notes) + "。")
                    notices.append(notice("simple-sheet", text))
                    html_result(markup, landscape)
                break
            try:
                convert_with_engine(engine, source, destination, work_dir)
                result["engine"] = engine
                break
            except Exception as error:  # 记录后尝试下一个引擎
                failures.append(f"{ENGINE_LABELS[engine]}：{error}")
        else:
            raise RuntimeError("所有可用引擎都转换失败。" + "；".join(failures))
        if failures:
            notices.insert(0, notice("engine-fallback", f"已改用 {ENGINE_LABELS[str(result['engine'])]}。" + "；".join(failures)))
    else:
        raise ValueError(f"暂不支持转成 PDF 的格式：{extension or source.name}")
    result["engineLabel"] = ENGINE_LABELS.get(str(result["engine"]), "WebView2 打印" if result["engine"] == "webview2" else "直接复制")
    return result


def merge_pdfs(sources: list[Path], destination: Path) -> None:
    if not sources:
        raise ValueError("至少需要一个 PDF")
    writer = PdfWriter()
    for source in sources:
        writer.append(str(source))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)


def split_pdf(source: Path, destination: Path, every: int, password: str | None) -> None:
    if every < 1:
        raise ValueError("每组页数必须大于 0")
    reader = PdfReader(source)
    if reader.is_encrypted and not reader.decrypt(password or ""):
        raise ValueError("PDF 密码不正确")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with temporary_directory() as temp:
        temp_dir = Path(temp)
        parts: list[Path] = []
        for start in range(0, len(reader.pages), every):
            writer = PdfWriter()
            for page in reader.pages[start : start + every]:
                writer.add_page(page)
            part = temp_dir / f"{source.stem}_{start + 1:04d}-{min(start + every, len(reader.pages)):04d}.pdf"
            with part.open("wb") as stream:
                writer.write(stream)
            parts.append(part)
        with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for part in parts:
                archive.write(part, part.name)


def encrypt_pdf(source: Path, destination: Path, password: str) -> None:
    if not password:
        raise ValueError("密码不能为空")
    reader = PdfReader(source)
    writer = PdfWriter()
    writer.clone_document_from_reader(reader)
    writer.encrypt(user_password=password, algorithm="AES-256")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)


def decrypt_pdf(source: Path, destination: Path, password: str) -> None:
    reader = PdfReader(source)
    if not reader.is_encrypted:
        raise ValueError("该 PDF 未加密")
    if not reader.decrypt(password):
        raise ValueError("PDF 密码不正确")
    writer = PdfWriter()
    writer.clone_document_from_reader(reader)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)


def _open_pdf(source: Path, password: str | None) -> PdfReader:
    reader = PdfReader(source)
    if reader.is_encrypted and not reader.decrypt(password or ""):
        raise ValueError("PDF 密码不正确")
    return reader


def _parse_page_spec(specification: str | None, page_count: int) -> list[int]:
    if not specification or not specification.strip():
        return list(range(page_count))
    indexes: list[int] = []
    for part in specification.replace("，", ",").split(","):
        token = part.strip()
        if not token:
            continue
        if "-" in token:
            start_text, end_text = token.split("-", 1)
            start, end = int(start_text), int(end_text)
            step = 1 if end >= start else -1
            indexes.extend(range(start - 1, end - 1 + step, step))
        else:
            indexes.append(int(token) - 1)
    if not indexes:
        raise ValueError("页码范围不能为空")
    invalid = [index + 1 for index in indexes if index < 0 or index >= page_count]
    if invalid:
        raise ValueError(f"页码超出范围：{invalid[0]}（文档共 {page_count} 页）")
    return indexes


def organize_pdf(source: Path, destination: Path, pages: str | None, rotate: int, password: str | None) -> None:
    if rotate not in {0, 90, 180, 270}:
        raise ValueError("旋转角度只能是 0、90、180 或 270")
    reader = _open_pdf(source, password)
    indexes = _parse_page_spec(pages, len(reader.pages))
    writer = PdfWriter()
    for index in indexes:
        page = reader.pages[index]
        if rotate:
            page.rotate(rotate)
        writer.add_page(page)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)


def compose_pdf(spec_path: Path, destination: Path, passwords: list[str]) -> dict[str, object]:
    """按页面管理的操作清单生成 PDF。

    清单 JSON：{"sources": [路径, ...], "items": [{"source": 序号, "page": 从 0 起的页号, "rotate": 0/90/180/270}
    或 {"blank": true, "width": 点, "height": 点}]}。rotate 在原页面旋转基础上叠加。
    passwords 与 sources 按序号对应，空字符串表示无密码。输出不加密。
    """
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    sources = [Path(value) for value in spec.get("sources", [])]
    items = spec.get("items", [])
    if not items:
        raise ValueError("没有可保存的页面")
    readers: dict[int, PdfReader] = {}

    def reader_for(index: int) -> PdfReader:
        if index not in readers:
            if index < 0 or index >= len(sources):
                raise ValueError(f"源文件序号无效：{index}")
            password = passwords[index] if index < len(passwords) else ""
            try:
                readers[index] = _open_pdf(sources[index], password or None)
            except ValueError:
                raise ValueError(f"{sources[index].name}：PDF 密码不正确" if password else f"{sources[index].name}：PDF 已加密，请输入密码") from None
        return readers[index]

    writer = PdfWriter()
    for item in items:
        if item.get("blank"):
            blank = writer.add_blank_page(width=float(item.get("width") or 595.28), height=float(item.get("height") or 841.89))
            if int(item.get("rotate") or 0) % 360:
                blank.rotate(int(item["rotate"]) % 360)
            continue
        reader = reader_for(int(item["source"]))
        page_index = int(item["page"])
        if page_index < 0 or page_index >= len(reader.pages):
            raise ValueError(f"页码超出范围：{page_index + 1}（{sources[int(item['source'])].name} 共 {len(reader.pages)} 页）")
        rotate = int(item.get("rotate") or 0) % 360
        if rotate not in {0, 90, 180, 270}:
            raise ValueError("旋转角度只能是 0、90、180 或 270")
        added = writer.add_page(reader.pages[page_index])
        if rotate:
            added.rotate(rotate)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)
    return {"pages": len(items)}


COMPRESSION_LEVELS: dict[str, tuple[int | None, int | None]] = {
    # 档位: (目标 DPI, JPEG 质量)；lossless 不改动图片内容
    "lossless": (None, None),
    "high": (150, 85),
    "balanced": (110, 75),
    "smallest": (72, 55),
}


def _pikepdf_open(source: Path, password: str | None):
    import pikepdf

    try:
        return pikepdf.open(source, password=password or "")
    except pikepdf.PasswordError:
        raise ValueError("PDF 密码不正确" if password else "PDF 已加密，请输入密码") from None


def _image_page_limits(pdf) -> dict:
    """每个图片对象出现过的最大页面尺寸（pt）。按“图片最多铺满整页”估算有效 DPI：宁可少压，不会压过头。"""
    limits: dict = {}
    for page in pdf.pages:
        box = page.mediabox
        width, height = abs(float(box[2]) - float(box[0])), abs(float(box[3]) - float(box[1]))
        if int(page.obj.get("/Rotate", 0) or 0) % 180:
            width, height = height, width
        try:
            images = list(page.get_images().values())
        except Exception:
            continue
        for image in images:
            previous = limits.get(image.objgen, (0.0, 0.0))
            limits[image.objgen] = (max(previous[0], width, height), max(previous[1], width, height))
    return limits


def _recompress_images(pdf, target_dpi: int | None, quality: int, grayscale: bool) -> int:
    import pikepdf
    from pikepdf import Name, PdfImage

    limits = _image_page_limits(pdf)
    mask_ids = set()
    for obj in pdf.objects:
        if isinstance(obj, pikepdf.Stream) and obj.get("/Subtype") == Name.Image:
            for key in ("/SMask", "/Mask"):
                mask = obj.get(key)
                if isinstance(mask, pikepdf.Stream):
                    mask_ids.add(mask.objgen)
    guard = ResourceGuard("压缩", _guard_directories(None))
    changed = 0
    for obj in list(pdf.objects):
        if not (isinstance(obj, pikepdf.Stream) and obj.get("/Subtype") == Name.Image):
            continue
        if obj.objgen in mask_ids or obj.objgen not in limits or bool(obj.get("/ImageMask", False)) or int(obj.get("/BitsPerComponent", 8)) != 8:
            continue
        guard.check(None, int(obj.get("/Width", 0)) * int(obj.get("/Height", 0)) * 4)
        try:
            original = PdfImage(obj)
            if original.mode not in {"RGB", "L"}:
                continue  # CMYK、索引色、专色等保持原样，避免色彩错误
            image = original.as_pil_image()
        except Exception:
            continue
        colorspace = obj.get("/ColorSpace")
        old_size = len(obj.read_raw_bytes())
        resized = image
        if target_dpi:
            longest_page = max(limits[obj.objgen])
            max_pixels = max(1, int(longest_page / 72 * target_dpi))
            ratio = min(max_pixels / max(image.width, image.height), 1.0)
            if ratio < 0.98:
                resized = image.resize((max(1, round(image.width * ratio)), max(1, round(image.height * ratio))), Image.LANCZOS)
        if grayscale and resized.mode != "L":
            resized = resized.convert("L")
        elif resized.mode not in {"RGB", "L"}:
            resized = resized.convert("RGB")
        buffer = BytesIO()
        resized.save(buffer, "JPEG", quality=quality, optimize=True)
        data = buffer.getvalue()
        became_gray = grayscale and image.mode != "L"
        if len(data) >= old_size and not became_gray:
            continue
        obj.write(data, filter=Name.DCTDecode)
        obj.Width = resized.width
        obj.Height = resized.height
        obj.BitsPerComponent = 8
        is_icc_rgb = isinstance(colorspace, pikepdf.Array) and len(colorspace) == 2 and colorspace[0] == Name.ICCBased and int(colorspace[1].get("/N", 3)) == 3
        if resized.mode == "L":
            obj.ColorSpace = Name.DeviceGray
        elif not is_icc_rgb:
            obj.ColorSpace = Name.DeviceRGB
        for key in ("/DecodeParms", "/Decode"):
            if key in obj:
                del obj[key]
        changed += 1
    return changed


def compress_pdf(source: Path, destination: Path, password: str | None, level: str = "lossless", grayscale: bool = False) -> dict[str, object]:
    """PDF 压缩：pikepdf（MPL-2.0）+ Pillow。四档；结果不小于原文件时保留原文件。"""
    import pikepdf

    if level not in COMPRESSION_LEVELS:
        raise ValueError(f"未知压缩档位：{level}")
    input_bytes = source.stat().st_size
    destination.parent.mkdir(parents=True, exist_ok=True)
    changed = 0
    with _pikepdf_open(source, password) as pdf:
        target_dpi, quality = COMPRESSION_LEVELS[level]
        if level != "lossless":
            changed = _recompress_images(pdf, target_dpi, quality or 75, grayscale)
        elif grayscale:
            changed = _recompress_images(pdf, None, 90, True)
        pdf.remove_unreferenced_resources()
        with temporary_directory() as temporary:
            candidate = Path(temporary) / "compressed.pdf"
            options: dict[str, object] = {"compress_streams": True, "recompress_flate": True, "object_stream_mode": pikepdf.ObjectStreamMode.generate}
            if pdf.is_encrypted:
                options["encryption"] = pikepdf.Encryption(owner=password or "", user=password or "", R=6)
            pdf.save(candidate, **options)
            output_bytes = candidate.stat().st_size
            kept_original = output_bytes >= input_bytes
            if kept_original:
                shutil.copyfile(source, destination)
                output_bytes = input_bytes
            else:
                shutil.move(str(candidate), destination)
    return {"inputBytes": input_bytes, "outputBytes": output_bytes, "keptOriginal": kept_original, "imagesRecompressed": changed, "level": level, "grayscale": grayscale}


def _watermark_points(width: float, height: float, position: str, count: int) -> list[tuple[float, float]]:
    count = max(1, min(36, count))
    if count > 1:
        columns = max(1, math.ceil(math.sqrt(count * width / max(height, 1))))
        rows = math.ceil(count / columns)
        return [
            (width * (column + 0.5) / columns, height * (row + 0.5) / rows)
            for row in range(rows)
            for column in range(columns)
        ][:count]
    anchors = {
        "top-left": (0.18, 0.84), "top-center": (0.50, 0.84), "top-right": (0.82, 0.84),
        "center-left": (0.18, 0.50), "center": (0.50, 0.50), "center-right": (0.82, 0.50),
        "bottom-left": (0.18, 0.16), "bottom-center": (0.50, 0.16), "bottom-right": (0.82, 0.16),
    }
    x_ratio, y_ratio = anchors.get(position, anchors["center"])
    return [(width * x_ratio, height * y_ratio)]


PAGE_NUMBER_FORMATS = {
    "plain": "{n}",
    "cn": "第 {n} 页",
    "of-total": "{n} / 共 {total} 页",
    "dash": "- {n} -",
}


def _parse_page_set(spec: str, count: int) -> set[int]:
    """自定义范围（物理页号，1 起算），如 "1-3,5,8-"。"""
    pages: set[int] = set()
    for part in re.split(r"[,，、\s]+", spec or ""):
        if not part:
            continue
        match = re.fullmatch(r"(\d*)\s*[-~～—]\s*(\d*)|(\d+)", part)
        if not match:
            raise ValueError(f"页码范围格式不正确：{part}")
        if match.group(3):
            first = last = int(match.group(3))
        else:
            first = int(match.group(1) or 1)
            last = int(match.group(2) or count)
        if first < 1 or last < first:
            raise ValueError(f"页码范围格式不正确：{part}")
        pages.update(range(first, min(last, count) + 1))
    if not pages:
        raise ValueError("自定义范围里没有有效页码")
    return pages


def stamp_targets(count: int, page_range: str, custom: str, skip_first: int) -> list[int]:
    """返回应用水印/页码的物理页号（1 起算）。跳过封面优先于范围。"""
    if page_range == "odd":
        chosen = {n for n in range(1, count + 1) if n % 2}
    elif page_range == "even":
        chosen = {n for n in range(1, count + 1) if n % 2 == 0}
    elif page_range == "custom":
        chosen = _parse_page_set(custom, count)
    else:
        chosen = set(range(1, count + 1))
    return sorted(n for n in chosen if n > max(0, skip_first))


def _legacy_stamp_options(watermark, watermark_image, watermark_position, watermark_count, watermark_size, watermark_opacity, watermark_angle, page_numbers) -> dict:
    """旧命令行参数（v0.6）转为选项对象，行为保持不变。"""
    return {
        "watermark": {"text": watermark or "", "image": watermark_image or "", "position": watermark_position, "count": watermark_count,
                      "size": watermark_size, "opacity": watermark_opacity, "angle": watermark_angle, "font": "song-cid"},
        "pageNumber": {"enabled": bool(page_numbers), "format": "legacy", "position": "bottom-center", "size": 12, "font": "song-cid"},
    }


def _text_font(key: str | None) -> str:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont

    if key == "song-cid":
        try:
            pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        except KeyError:
            pass
        return "STSong-Light"
    from pdf_annotate import register_font
    return register_font(key or "hei")


STAMP_MARGIN = 28.0


def _edge_anchor(position: str, width: float, height: float, size: float) -> tuple[float, float, str]:
    """页码/页眉页脚的基线位置（显示方向坐标）。position 形如 top-left / bottom-center。"""
    vertical, _, horizontal = position.partition("-")
    y = height - STAMP_MARGIN * 0.8 - size * 0.8 if vertical == "top" else STAMP_MARGIN * 0.8
    if horizontal == "left":
        return STAMP_MARGIN, y, "left"
    if horizontal == "right":
        return width - STAMP_MARGIN, y, "right"
    return width / 2, y, "center"


def _draw_aligned(canvas, x: float, y: float, align: str, text: str) -> None:
    if align == "left":
        canvas.drawString(x, y, text)
    elif align == "right":
        canvas.drawRightString(x, y, text)
    else:
        canvas.drawCentredString(x, y, text)


def stamp_pdf(source: Path, destination: Path, options: dict, password: str | None) -> dict[str, object]:
    """水印、页码、页眉页脚。options 字段见 src/stamp/stampOptions.ts；坐标按页面显示方向（已处理 /Rotate 与裁剪框）。"""
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen.canvas import Canvas

    mark = options.get("watermark") or {}
    numbering = options.get("pageNumber") or {}
    header = options.get("header") or {}
    footer = options.get("footer") or {}
    text = str(mark.get("text") or "")
    image_name = str(mark.get("image") or "")
    header_text = str(header.get("text") or "").strip()
    footer_text = str(footer.get("text") or "").strip()
    if not text and not image_name and not numbering.get("enabled") and not header_text and not footer_text:
        raise ValueError("请填写水印文字、选择水印图片、启用页码或填写页眉页脚")
    image_reader = None
    image_ratio = 1.0
    if image_name:
        image_path = Path(image_name)
        if not image_path.is_file() or image_path.suffix.lower() not in IMAGE_EXTENSIONS:
            raise ValueError("水印图片不存在或格式不支持")
        image_reader = ImageReader(str(image_path))
        image_width, image_height = image_reader.getSize()
        image_ratio = image_height / max(image_width, 1)
    reader = _open_pdf(source, password)
    count = len(reader.pages)
    targets = stamp_targets(count, str(options.get("range") or "all"), str(options.get("custom") or ""), int(options.get("skipFirst") or 0))
    if not targets:
        raise ValueError("应用范围内没有页面（检查范围和跳过封面的设置）")
    target_set = set(targets)
    start = int(numbering.get("start") or 1)
    total = (len(targets) + start - 1) if numbering.get("totalMode", "numbered") == "numbered" else count
    number_format = str(numbering.get("format") or "plain")
    mark_font = _text_font(mark.get("font")) if text else ""
    number_font = _text_font(numbering.get("font")) if numbering.get("enabled") else ""
    edge_font = _text_font(options.get("edgeFont") or numbering.get("font")) if (header_text or footer_text) else ""
    edge_size = max(6.0, min(36.0, float(options.get("edgeSize") or 10)))
    writer = PdfWriter()
    for index, page in enumerate(reader.pages, 1):
        if index not in target_set:
            writer.add_page(page)
            continue
        ordinal = targets.index(index) + start
        box = page.cropbox
        rotation = int(page.get("/Rotate", 0) or 0) % 360
        width, height = (float(box.height), float(box.width)) if rotation % 180 else (float(box.width), float(box.height))
        overlay_buffer = BytesIO()
        canvas = Canvas(overlay_buffer, pagesize=(width, height))
        if text:
            font_size = max(8.0, min(160.0, float(mark.get("size") or 34)))
            opacity = max(0.03, min(1.0, float(mark.get("opacity") or 0.18)))
            # CSS 预览角度顺时针为正，ReportLab 逆时针为正，取反保持与预览一致。
            angle = -max(-90.0, min(90.0, float(mark.get("angle") or 0)))
            for mark_x, mark_y in _watermark_points(width, height, str(mark.get("position") or "center"), int(mark.get("count") or 1)):
                canvas.saveState()
                canvas.setFillAlpha(opacity)
                canvas.setFillColorRGB(0.25, 0.28, 0.30)
                canvas.translate(mark_x, mark_y)
                canvas.rotate(angle)
                canvas.setFont(mark_font, font_size)
                canvas.drawCentredString(0, -font_size * 0.32, text)
                canvas.restoreState()
        if image_reader:
            density = max(1, min(36, int(mark.get("count") or 12)))
            mark_width = min(width * 0.2, 130) * (1.6 if density == 1 else 1.0)
            mark_height = mark_width * image_ratio
            for mark_x, mark_y in _watermark_points(width, height, str(mark.get("position") or "center"), density):
                canvas.saveState()
                canvas.setFillAlpha(max(0.03, min(1.0, float(mark.get("imageOpacity") or 0.16))))
                canvas.translate(mark_x, mark_y)
                canvas.rotate(-float(mark.get("angle") if mark.get("angle") is not None else -28))
                canvas.drawImage(image_reader, -mark_width / 2, -mark_height / 2, width=mark_width, height=mark_height, preserveAspectRatio=True, mask="auto")
                canvas.restoreState()
        if numbering.get("enabled"):
            size = max(6.0, min(48.0, float(numbering.get("size") or 12)))
            if number_format == "legacy":
                label = f"第 {ordinal} / {total} 页"
            else:
                label = PAGE_NUMBER_FORMATS.get(number_format, "{n}").format(n=ordinal, total=total)
            x, y, align = _edge_anchor(str(numbering.get("position") or "bottom-center"), width, height, size)
            canvas.setFillColorRGB(0.2, 0.2, 0.2)
            canvas.setFont(number_font, size)
            _draw_aligned(canvas, x, y, align, label)
        for content, vertical, align in ((header_text, "top", header.get("align")), (footer_text, "bottom", footer.get("align"))):
            if not content:
                continue
            content = content.replace("{page}", str(ordinal)).replace("{total}", str(total))
            x, y, anchor = _edge_anchor(f"{vertical}-{align or 'center'}", width, height, edge_size)
            if numbering.get("enabled") and str(numbering.get("position") or "bottom-center") == f"{vertical}-{align or 'center'}":
                # 与页码同一位置时，页眉页脚让出一行（页码贴边）
                shift = max(6.0, min(48.0, float(numbering.get("size") or 12))) * 1.4
                y = y - shift if vertical == "top" else y + shift
            canvas.setFillColorRGB(0.3, 0.3, 0.3)
            canvas.setFont(edge_font, edge_size)
            _draw_aligned(canvas, x, y, anchor, content)
        canvas.save()
        overlay_buffer.seek(0)
        overlay = PdfReader(overlay_buffer).pages[0]
        page.merge_transformed_page(overlay, _rotation_transform(page), over=True, expand=False)
        writer.add_page(page)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as stream:
        writer.write(stream)
    return {"stampedPages": len(targets)}


def pdf_to_text(source: Path, destination: Path, output_format: str, password: str | None) -> None:
    reader = PdfReader(source)
    if reader.is_encrypted and not reader.decrypt(password or ""):
        raise ValueError("PDF 密码不正确")
    pages = []
    for number, page in enumerate(reader.pages, 1):
        progress.page("正在提取", number, len(reader.pages))
        pages.append((page.extract_text() or "").strip())
    if not any(pages):
        raise ValueError("未提取到电子文字：该文档可能是扫描件，请使用 OCR")
    if output_format == "markdown":
        content = "\n\n".join(f"## 第 {index} 页\n\n{text}" for index, text in enumerate(pages, 1) if text)
    else:
        content = "\n\n".join(f"===== 第 {index} 页 =====\n{text}" for index, text in enumerate(pages, 1) if text)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(content, encoding="utf-8")


def pdf_to_images(source: Path, destination: Path, dpi: int, image_format: str, password: str | None) -> None:
    if dpi < 72 or dpi > 600:
        raise ValueError("图片 DPI 必须在 72 到 600 之间")
    destination.parent.mkdir(parents=True, exist_ok=True)
    suffix = "jpg" if image_format == "jpeg" else "png"
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for index, image, _ in _iter_rendered_pages(source, password, dpi, "PDF 转图片", destination, progress_label="正在导出"):
            buffer = BytesIO()
            if suffix == "jpg":
                image.save(buffer, "JPEG", quality=90, dpi=(dpi, dpi))
            else:
                _compact_for_png(image).save(buffer, "PNG", dpi=(dpi, dpi))
            del image
            archive.writestr(f"{source.stem}_{index:04d}.{suffix}", buffer.getvalue(), compress_type=zipfile.ZIP_STORED)


OCR_DPI = 200
_OCR_DROPPED: dict[int, int] = {}  # 页号 → 看不清而没有写入结果的行数（每次命令是独立进程，main 结束时转成提示）


def _page_list(numbers: dict[int, int], limit: int = 10) -> str:
    ordered = sorted(numbers)
    return "、".join(map(str, ordered[:limit])) + (f" 等 {len(ordered)}" if len(ordered) > limit else "")


def _ocr_dropped_notices() -> list[dict[str, str]]:
    if not _OCR_DROPPED:
        return []
    return [notice("ocr-dropped", f"有 {sum(_OCR_DROPPED.values())} 处内容太模糊没能识别，没有写入结果，请对照原件核对：第 {_page_list(_OCR_DROPPED)} 页。")]


def _ocr_pages(source: Path, password: str | None, page_numbers: list[int] | None = None, destination: Path | None = None, progress_label: str | None = "正在识别", original_coords: bool = False):
    """逐页 OCR 生成器：产出 (页号, BGR 图像, (宽pt, 高pt), 识别记录)。内存中只保留当前页。

    倾斜校正（ocr_deskew，FNT_OCR_DESKEW=0 可关闭）：识别前把倾斜页摆正，产出的是摆正后的图像与坐标；
    original_coords=True 时把识别框映射回原图坐标（可搜索 PDF 保留原页面时用）。
    """
    import ocr_deskew
    import cv2
    import numpy as np
    import ocr_lines

    progress.report("ocr-load", "正在加载 OCR 模型…")
    engine = ocr_lines.create_engine()
    extension = source.suffix.lower()

    use_deskew = ocr_deskew.enabled()

    def recognize(image):
        matrix = None
        if use_deskew:
            image, _angle, matrix = ocr_deskew.deskew(image)
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
        normalized = cv2.normalize(gray, None, 0, 255, cv2.NORM_MINMAX)
        result = engine(normalized)
        records: list[dict[str, object]] = []
        if result and result.txts:
            for box, text, score in zip(result.boxes, result.txts, result.scores):
                points = box.tolist()
                if matrix is not None and original_coords:
                    points = ocr_deskew.unrotate_box(points, matrix)
                records.append({"box": points, "text": text, "score": float(score)})
        return image, records

    if extension == ".pdf":
        for number, pil_image, page_size in _iter_rendered_pages(source, password, OCR_DPI, "OCR", destination, page_numbers, progress_label):
            image = cv2.cvtColor(np.asarray(pil_image), cv2.COLOR_RGB2BGR)
            del pil_image
            image, records = recognize(image)
            if engine.dropped:
                _OCR_DROPPED[number] = engine.dropped
            yield number, image, page_size, records
    elif extension in IMAGE_EXTENSIONS:
        image = cv2.imread(str(source), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError(f"无法读取图片：{source.name}")
        image, records = recognize(image)
        if engine.dropped:
            _OCR_DROPPED[1] = engine.dropped
        yield 1, image, (float(image.shape[1]), float(image.shape[0])), records
    else:
        raise ValueError("OCR 仅支持图片或 PDF")


_OCR_FONT_NAME: str | None = None


def _ocr_font() -> str:
    global _OCR_FONT_NAME
    if _OCR_FONT_NAME:
        return _OCR_FONT_NAME
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.ttfonts import TTFont

    font_path = _font_path()
    try:
        if font_path.suffix.lower() == ".ttc":
            pdfmetrics.registerFont(TTFont("fnt-ocr", str(font_path), subfontIndex=0))
        else:
            pdfmetrics.registerFont(TTFont("fnt-ocr", str(font_path)))
        _OCR_FONT_NAME = "fnt-ocr"
    except Exception:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        _OCR_FONT_NAME = "STSong-Light"
    return _OCR_FONT_NAME


def _ocr_text_layer_page(page_size: tuple[float, float], image_size: tuple[int, int], records: list[dict[str, object]]):
    """reportlab（BSD）生成只含隐藏文字（渲染模式 3）的单页 PDF，坐标与渲染出的显示页面一致。"""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfgen.canvas import Canvas

    font_name = _ocr_font()
    page_width, page_height = page_size
    image_width, image_height = image_size
    scale_x, scale_y = page_width / image_width, page_height / image_height
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(page_width, page_height), pageCompression=1)
    for record in records:
        text = str(record["text"]).strip()
        if not text:
            continue
        box = record["box"]
        x0 = min(point[0] for point in box) * scale_x
        x1 = max(point[0] for point in box) * scale_x
        y0 = min(point[1] for point in box) * scale_y
        y1 = max(point[1] for point in box) * scale_y
        size = max(2.0, (y1 - y0) * 0.82)
        natural = pdfmetrics.stringWidth(text, font_name, size) or 1.0
        text_object = canvas.beginText()
        text_object.setTextRenderMode(3)
        text_object.setFont(font_name, size)
        text_object.setHorizScale(max(10.0, min(1000.0, (x1 - x0) / natural * 100)))
        text_object.setTextOrigin(x0, page_height - y1 + (y1 - y0) * 0.18)
        text_object.textOut(text)
        canvas.drawText(text_object)
    canvas.showPage()
    canvas.save()
    buffer.seek(0)
    return PdfReader(buffer).pages[0]


def _rotation_transform(page):
    """把“显示方向”的文字层映射回原始页面坐标（处理 /Rotate 与裁剪框偏移）。"""
    from pypdf import Transformation

    box = page.cropbox
    left, bottom = float(box.left), float(box.bottom)
    width, height = float(box.width), float(box.height)
    rotation = int(page.get("/Rotate", 0) or 0) % 360
    matrices = {
        0: (1, 0, 0, 1, 0, 0),
        90: (0, 1, -1, 0, width, 0),
        180: (-1, 0, 0, -1, width, height),
        270: (0, -1, 1, 0, 0, height),
    }
    a, b, c, d, e, f = matrices.get(rotation, matrices[0])
    return Transformation((a, b, c, d, e + left, f + bottom))


def ocr_to_output(source: Path, destination: Path, output_format: str, password: str | None, min_confidence: float, merge_lines: bool = False) -> list[dict[str, str]]:
    """返回额外的质量提示。merge_lines 只对 text / markdown 生效：把同一段的行合并成一行。"""
    destination.parent.mkdir(parents=True, exist_ok=True)

    if output_format in {"text", "markdown"}:
        page_blocks: list[str] = []
        split_numbers: dict[int, int] = {}
        for page_number, image, page_size, records in _ocr_pages(source, password, destination=destination):
            lines = []
            if merge_lines:
                import ocr_lines

                lines, split = ocr_lines.merge_paragraphs(page_size, (image.shape[1], image.shape[0]), records, min_confidence)
                if split:
                    split_numbers[page_number] = split
            for record in records if not merge_lines else ():
                text = str(record["text"])
                score = float(record["score"])
                lines.append(text if score >= min_confidence else f"[低置信度 {score:.0%}] {text}")
            heading = f"## 第 {page_number} 页" if output_format == "markdown" else f"===== 第 {page_number} 页 ====="
            page_blocks.append(f"{heading}\n\n" + ("\n\n" if merge_lines and output_format == "markdown" else "\n").join(lines))
        destination.write_text("\n\n".join(page_blocks), encoding="utf-8")
        if split_numbers:
            return [notice("ocr-split-number", f"有 {sum(split_numbers.values())} 处数字在行尾断开，没有自动拼接，请核对：第 {_page_list(split_numbers)} 页。")]
        return []

    if output_format == "docx":
        from docx import Document
        from docx.enum.text import WD_COLOR_INDEX

        document = Document()
        for page_number, _, _, records in _ocr_pages(source, password, destination=destination):
            document.add_heading(f"第 {page_number} 页", level=1)
            for record in records:
                paragraph = document.add_paragraph()
                run = paragraph.add_run(str(record["text"]))
                score = float(record["score"])
                if score < min_confidence:
                    run.font.highlight_color = WD_COLOR_INDEX.YELLOW
                    run.add_text(f"  [低置信度 {score:.0%}]")
        progress.check_cancel()
        progress.report("writing", "正在保存…", percent=99)
        document.save(destination)
        return []

    if output_format == "searchable-pdf":
        # 文字层：reportlab 生成隐藏文字，pypdf 叠加到原页面（保留原页面内容，不再整页重新栅格化）。
        import cv2
        from reportlab.lib.utils import ImageReader
        from reportlab.pdfgen.canvas import Canvas

        writer = PdfWriter()
        if source.suffix.lower() == ".pdf":
            reader = _open_pdf(source, password)
            # 已有电子文字的页面原样保留，只对无文字（扫描）页做 OCR，避免重复文字层
            scanned = [index for index, page in enumerate(reader.pages, 1) if len((page.extract_text() or "").strip()) < 8]
            layers: dict[int, object] = {}
            if scanned:
                for page_number, image, page_size, records in _ocr_pages(source, password, page_numbers=scanned, destination=destination, original_coords=True):
                    if records:
                        layers[page_number] = _ocr_text_layer_page(page_size, (image.shape[1], image.shape[0]), records)
            for page_number, page in enumerate(reader.pages, 1):
                if page_number in layers:
                    page.merge_transformed_page(layers[page_number], _rotation_transform(page), over=True, expand=False)
                writer.add_page(page)
        else:
            for _, image, page_size, records in _ocr_pages(source, password, destination=destination):
                buffer = BytesIO()
                canvas = Canvas(buffer, pagesize=page_size, pageCompression=1)
                ok, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
                if not ok:
                    raise RuntimeError("无法编码 OCR 页面")
                canvas.drawImage(ImageReader(BytesIO(encoded.tobytes())), 0, 0, width=page_size[0], height=page_size[1])
                canvas.showPage()
                canvas.save()
                buffer.seek(0)
                page = PdfReader(buffer).pages[0]
                if records:
                    page.merge_page(_ocr_text_layer_page(page_size, (image.shape[1], image.shape[0]), records), over=True)
                writer.add_page(page)
        progress.check_cancel()
        progress.report("writing", "正在保存…", percent=99)
        with destination.open("wb") as stream:
            writer.write(stream)
        return []

    raise ValueError(f"不支持的 OCR 输出格式：{output_format}")


# ---------------------------------------------------------------------------
# PDF → Word 区块：自研引擎 pdf_word.py（pdfplumber + pypdfium2 + python-docx），
# 已移除 pdf2docx / PyMuPDF（AGPL）。扫描页逐页交给现有 OCR。
# 返回值里的 notices 由统一的“质量提示”组件显示（notice() 生成 {code, label, level, text}）。
# ---------------------------------------------------------------------------
PDF_WORD_NOTICE = "版式还原为近似结果，多栏/复杂定位可能偏差。"


def pdf_to_word(
    source: Path, destination: Path, password: str | None, *, mode: str = "layout", ocr: str = "auto",
) -> dict[str, object]:
    import pdf_word

    total = len(_open_pdf(source, password).pages)  # 统一的“已加密/密码不正确”提示
    destination.parent.mkdir(parents=True, exist_ok=True)
    guard = ResourceGuard("PDF 转 Word", _guard_directories(destination))
    reported = {"page": 0}

    def check(number: int | None = None, pending_bytes: int = 0) -> None:
        if number and number != reported["page"]:
            reported["page"] = number
            progress.page("正在转换", number, total)
        guard.check(number, pending_bytes)

    stats = pdf_word.convert(
        source,
        destination,
        password,
        ocr_pages=lambda numbers: _ocr_pages(source, password, page_numbers=numbers, destination=destination, progress_label=None),
        check=check,
        mode=mode,
        ocr=ocr,
    )
    if mode == "text":
        notices = [notice("pdf-word-text-only", "只保留文字，图片和版式已省略。")]
    else:
        notices = [notice("pdf-word-approx", PDF_WORD_NOTICE)]
    ocr_pages = list(stats.get("ocrPages") or [])
    if ocr_pages:
        notices.append(notice("ocr", f"{len(ocr_pages)} 页通过 OCR 识别，可能存在识别错误。"))
    if stats.get("lowConfidence"):
        notices.append(notice("ocr-low-confidence", f"{stats['lowConfidence']} 处 OCR 文字置信度较低，已用黄色底色标记，请人工核对。"))
    skipped = stats.get("ocrSkippedPages")
    if skipped:
        numbers = "、".join(map(str, skipped))
        notices.append(notice("ocr-skipped", f"已跳过 OCR 的扫描页：第 {numbers} 页。"))
    return {"notices": notices, "stats": stats}


# ------------------------------ PDF → Word 区块结束 ------------------------------


def _ocr_records_to_rows(records: list[dict[str, object]]) -> list[list[tuple[str, float]]]:
    if not records:
        return []
    ordered = sorted(records, key=lambda record: (sum(point[1] for point in record["box"]) / 4, min(point[0] for point in record["box"])))
    rows: list[list[dict[str, object]]] = []
    for record in ordered:
        center_y = sum(point[1] for point in record["box"]) / 4
        height = max(point[1] for point in record["box"]) - min(point[1] for point in record["box"])
        if not rows:
            rows.append([record])
            continue
        previous_y = sum(point[1] for point in rows[-1][0]["box"]) / 4
        if abs(center_y - previous_y) <= max(8, height * 0.7):
            rows[-1].append(record)
        else:
            rows.append([record])
    return [[(str(record["text"]), float(record["score"])) for record in sorted(row, key=lambda item: min(point[0] for point in item["box"]))] for row in rows]


def pdf_to_excel(source: Path, destination: Path, password: str | None, min_confidence: float) -> dict[str, int]:
    import pdfplumber
    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

    # PDF 字体缺少对应文字时会读出控制字符，写进工作表会报错；换成方框，方便核对时看到缺字
    def clean(text: object) -> str:
        return ILLEGAL_CHARACTERS_RE.sub("□", str(text or ""))

    tables: list[tuple[int, list[list[tuple[str, float]]], str]] = []
    raw_rows: list[list[object]] = [["页码", "x0", "top", "x1", "bottom", "文字", "置信度", "来源"]]
    scanned_pages: list[int] = []
    with pdfplumber.open(source, password=password or None) as document:
        for page_number, page in enumerate(document.pages, 1):
            progress.page("正在分析", page_number, len(document.pages))
            words = page.extract_words(use_text_flow=True, keep_blank_chars=False)
            for word in words:
                raw_rows.append([page_number, word.get("x0"), word.get("top"), word.get("x1"), word.get("bottom"), clean(word.get("text")), 1.0, "电子文字"])
            if not words:
                scanned_pages.append(page_number)
                continue
            found: list[list[list[str | None]]] = []
            for settings in ({}, {"vertical_strategy": "text", "horizontal_strategy": "text", "min_words_vertical": 2, "min_words_horizontal": 1}):
                for table in page.extract_tables(table_settings=settings):
                    normalized = [[clean(cell).strip() for cell in row] for row in table if any((cell or "").strip() for cell in row)]
                    if normalized and normalized not in found:
                        found.append(normalized)
            for table in found:
                rows = [[(cell, 1.0) for cell in row] for row in table]
                tables.append((page_number, rows, "电子表格"))

    if scanned_pages:
        for page_number, _, _, records in _ocr_pages(source, password, page_numbers=scanned_pages, destination=destination):
            for record in records:
                box = record["box"]
                raw_rows.append([page_number, min(point[0] for point in box), min(point[1] for point in box), max(point[0] for point in box), max(point[1] for point in box), clean(record["text"]), record["score"], "OCR"])
            rows = _ocr_records_to_rows(records)
            if rows:
                tables.append((page_number, rows, "OCR 无框表格回退"))

    workbook = Workbook()
    workbook.remove(workbook.active)
    header_fill = PatternFill("solid", fgColor="E8E6FF")
    low_fill = PatternFill("solid", fgColor="FFF1A8")
    low_cells = 0
    for table_index, (page_number, rows, source_kind) in enumerate(tables, 1):
        sheet = workbook.create_sheet(f"表{table_index}_页{page_number}"[:31])
        sheet.freeze_panes = "A2"
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        for row_index, row in enumerate(rows, 1):
            for column_index, (value, score) in enumerate(row, 1):
                cell = sheet.cell(row=row_index, column=column_index, value=value)
                cell.alignment = Alignment(vertical="top", wrap_text=True)
                if row_index == 1:
                    cell.font = Font(bold=True)
                    cell.fill = header_fill
                if score < min_confidence:
                    low_cells += 1
                    cell.fill = low_fill
                    cell.comment = Comment(f"OCR 置信度 {score:.1%}，请人工核对。来源：{source_kind}", "FNT")
        for column in sheet.columns:
            maximum = min(48, max(10, max(len(str(cell.value or "")) for cell in column) + 2))
            sheet.column_dimensions[column[0].column_letter].width = maximum
        sheet["A1"].comment = Comment(f"来源页：{page_number}；提取方式：{source_kind}。空白单元格可能对应合并区域，请结合 Raw 表核对。", "FNT")

    raw = workbook.create_sheet("Raw")
    for row in raw_rows:
        raw.append(row)
    raw.freeze_panes = "A2"
    for cell in raw[1]:
        cell.font = Font(bold=True)
        cell.fill = header_fill
    widths = [8, 12, 12, 12, 12, 42, 12, 14]
    for index, width in enumerate(widths, 1):
        raw.column_dimensions[raw.cell(1, index).column_letter].width = width
    if not tables:
        notice = workbook.create_sheet("说明", 0)
        notice["A1"] = "未识别到结构化表格，请查看 Raw 工作表中的坐标文字。"
        notice.column_dimensions["A"].width = 72
    destination.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(destination)
    return {"ocrPages": len(scanned_pages), "lowConfidence": low_cells}


def pdf_to_ppt(source: Path, destination: Path, password: str | None, dpi: int) -> None:
    from pptx import Presentation
    from pptx.util import Inches

    if dpi < 96 or dpi > 300:
        raise ValueError("PPT 渲染 DPI 必须在 96 到 300 之间")
    presentation = Presentation()
    presentation.slide_width = Inches(10)
    while presentation.slides:
        relationship_id = presentation.slides._sldIdLst[-1].rId
        presentation.part.drop_rel(relationship_id)
        del presentation.slides._sldIdLst[-1]
    with temporary_directory() as temporary:
        temp_dir = Path(temporary)
        count = 0
        for index, image, (page_width, page_height) in _iter_rendered_pages(source, password, dpi, "PDF 转 PPT", destination, progress_label="正在生成"):
            if count == 0:
                presentation.slide_height = int(presentation.slide_width * page_height / page_width)
            count += 1
            image_path = temp_dir / f"page-{index:04d}.png"
            _compact_for_png(image).save(image_path, "PNG")
            del image
            slide = presentation.slides.add_slide(presentation.slide_layouts[6])
            image_ratio = page_width / page_height
            slide_ratio = presentation.slide_width / presentation.slide_height
            if image_ratio > slide_ratio:
                width = presentation.slide_width
                height = int(width / image_ratio)
                left = 0
                top = int((presentation.slide_height - height) / 2)
            else:
                height = presentation.slide_height
                width = int(height * image_ratio)
                top = 0
                left = int((presentation.slide_width - width) / 2)
            slide.shapes.add_picture(str(image_path), left, top, width=width, height=height)
        if count == 0:
            raise ValueError("PDF 没有页面")
        destination.parent.mkdir(parents=True, exist_ok=True)
        presentation.save(destination)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    images = subparsers.add_parser("images-to-pdf")
    images.add_argument("--destination", required=True)
    images.add_argument("--source", action="append", required=True)
    scan_images = subparsers.add_parser("images-to-scan-pdf")
    scan_images.add_argument("--destination", required=True)
    scan_images.add_argument("--source", action="append", required=True)
    merge = subparsers.add_parser("merge-pdf")
    merge.add_argument("--destination", required=True)
    merge.add_argument("--source", action="append", required=True)
    split = subparsers.add_parser("split-pdf")
    split.add_argument("--source", required=True)
    split.add_argument("--destination", required=True)
    split.add_argument("--every", type=int, default=1)
    split.add_argument("--password")
    encrypt = subparsers.add_parser("encrypt-pdf")
    encrypt.add_argument("--source", required=True)
    encrypt.add_argument("--destination", required=True)
    encrypt.add_argument("--password", required=True)
    decrypt = subparsers.add_parser("decrypt-pdf")
    decrypt.add_argument("--source", required=True)
    decrypt.add_argument("--destination", required=True)
    decrypt.add_argument("--password", required=True)
    organize = subparsers.add_parser("organize-pdf")
    organize.add_argument("--source", required=True)
    organize.add_argument("--destination", required=True)
    organize.add_argument("--pages")
    organize.add_argument("--rotate", type=int, default=0)
    organize.add_argument("--password")
    compose = subparsers.add_parser("compose-pdf")
    compose.add_argument("--spec", required=True)
    compose.add_argument("--destination", required=True)
    compose.add_argument("--password", action="append", default=[])
    compress = subparsers.add_parser("compress-pdf")
    compress.add_argument("--source", required=True)
    compress.add_argument("--destination", required=True)
    compress.add_argument("--password")
    compress.add_argument("--level", choices=list(COMPRESSION_LEVELS), default="lossless")
    compress.add_argument("--grayscale", action="store_true")
    annotate = subparsers.add_parser("annotate-pdf")
    annotate.add_argument("--spec", required=True)
    annotate.add_argument("--source", required=True)
    annotate.add_argument("--destination", required=True)
    annotate.add_argument("--password")
    edit_inspect = subparsers.add_parser("edit-inspect")
    edit_inspect.add_argument("--source", required=True)
    edit_inspect.add_argument("--page", type=int, default=0)
    edit_inspect.add_argument("--password")
    subparsers.add_parser("edit-fonts")
    edit_apply = subparsers.add_parser("edit-apply")
    edit_apply.add_argument("--spec", required=True)
    edit_apply.add_argument("--source", required=True)
    edit_apply.add_argument("--destination", required=True)
    edit_apply.add_argument("--password")
    stamp = subparsers.add_parser("stamp-pdf")
    stamp.add_argument("--source", required=True)
    stamp.add_argument("--destination", required=True)
    stamp.add_argument("--watermark")
    stamp.add_argument("--watermark-image")
    stamp.add_argument("--watermark-position", choices=["top-left", "top-center", "top-right", "center-left", "center", "center-right", "bottom-left", "bottom-center", "bottom-right"], default="center")
    stamp.add_argument("--watermark-count", type=int, default=12)
    stamp.add_argument("--watermark-size", type=float, default=34)
    stamp.add_argument("--watermark-opacity", type=float, default=0.18)
    stamp.add_argument("--watermark-angle", type=float, default=-35)
    stamp.add_argument("--page-numbers", action="store_true")
    stamp.add_argument("--options", help="JSON 选项；给出时忽略旧的水印/页码参数")
    stamp.add_argument("--password")
    text = subparsers.add_parser("pdf-to-text")
    text.add_argument("--source", required=True)
    text.add_argument("--destination", required=True)
    text.add_argument("--format", choices=["text", "markdown"], default="text")
    text.add_argument("--password")
    prepare = subparsers.add_parser("prepare-pdf")
    prepare.add_argument("--source", required=True)
    prepare.add_argument("--destination", required=True)
    prepare.add_argument("--work-dir", required=True)
    worker = subparsers.add_parser("com-worker")
    worker.add_argument("--engine", required=True)
    worker.add_argument("--source", required=True)
    worker.add_argument("--destination", required=True)
    worker.add_argument("--pid-file", required=True)
    subparsers.add_parser("engine-status")
    images_export = subparsers.add_parser("pdf-to-images")
    images_export.add_argument("--source", required=True)
    images_export.add_argument("--destination", required=True)
    images_export.add_argument("--dpi", type=int, default=150)
    images_export.add_argument("--format", choices=["png", "jpeg"], default="png")
    images_export.add_argument("--password")
    word = subparsers.add_parser("pdf-to-word")
    word.add_argument("--source", required=True)
    word.add_argument("--destination", required=True)
    word.add_argument("--password")
    word.add_argument("--mode", choices=("layout", "text"), default="layout")
    word.add_argument("--ocr", choices=("auto", "off"), default="auto")
    ocr = subparsers.add_parser("ocr-document")
    ocr.add_argument("--source", required=True)
    ocr.add_argument("--destination", required=True)
    ocr.add_argument("--format", choices=["text", "markdown", "docx", "searchable-pdf"], required=True)
    ocr.add_argument("--password")
    ocr.add_argument("--min-confidence", type=float, default=0.80)
    ocr.add_argument("--merge-lines", action="store_true")
    excel = subparsers.add_parser("pdf-to-excel")
    excel.add_argument("--source", required=True)
    excel.add_argument("--destination", required=True)
    excel.add_argument("--password")
    excel.add_argument("--min-confidence", type=float, default=0.80)
    ppt = subparsers.add_parser("pdf-to-ppt")
    ppt.add_argument("--source", required=True)
    ppt.add_argument("--destination", required=True)
    ppt.add_argument("--password")
    ppt.add_argument("--dpi", type=int, default=150)
    return parser


# 这些命令的 --destination 是用户可见的最终输出：先写同目录的临时文件，成功后再原子替换，
# 取消、失败或进程被强制结束都不会动到原有的同名文件（v0.7.3）。
# 不在内的：edit-inspect/edit-fonts/engine-status 不写文件；prepare-pdf、com-worker 的目标本就在临时工作目录里。
UNSTAGED_COMMANDS = {"edit-inspect", "edit-fonts", "engine-status", "prepare-pdf", "com-worker"}
PARTIAL_MARKER = ".docbox-partial"


def partial_path(destination: Path) -> Path:
    """与 lib.rs 的 partial_path 保持一致：同目录、保留扩展名（部分写入库按扩展名判断格式）。"""
    return destination.with_name(f"{destination.stem}{PARTIAL_MARKER}{destination.suffix}")


def _remove_quietly(path: Path) -> None:
    try:
        if path.is_file():
            path.unlink()
    except OSError:
        pass


def main() -> None:
    args = build_parser().parse_args()
    destination = Path(args.destination) if getattr(args, "destination", None) else None
    if destination is None or args.command in UNSTAGED_COMMANDS:
        print(json.dumps(_run(args), ensure_ascii=False))
        return
    partial = partial_path(destination)
    _remove_quietly(partial)
    args.destination = str(partial)
    try:
        result = _run(args)
        if not partial.is_file():
            raise RuntimeError("未生成输出文件")
        try:
            os.replace(partial, destination)
        except PermissionError as error:
            raise PermissionError(f"无法写入 {destination.name}：文件可能正被其他程序打开，请关闭后重试") from error
    except BaseException:
        _remove_quietly(partial)
        raise
    print(json.dumps(result, ensure_ascii=False))


def _run(args) -> dict[str, object]:
    result: dict[str, object] = {"ok": True}
    if args.command == "images-to-pdf":
        images_to_pdf([Path(value) for value in args.source], Path(args.destination))
    elif args.command == "images-to-scan-pdf":
        images_to_scan_pdf([Path(value) for value in args.source], Path(args.destination))
    elif args.command == "merge-pdf":
        merge_pdfs([Path(value) for value in args.source], Path(args.destination))
    elif args.command == "split-pdf":
        split_pdf(Path(args.source), Path(args.destination), args.every, args.password)
    elif args.command == "encrypt-pdf":
        encrypt_pdf(Path(args.source), Path(args.destination), args.password)
    elif args.command == "decrypt-pdf":
        decrypt_pdf(Path(args.source), Path(args.destination), args.password)
    elif args.command == "organize-pdf":
        organize_pdf(Path(args.source), Path(args.destination), args.pages, args.rotate, args.password)
    elif args.command == "compose-pdf":
        result.update(compose_pdf(Path(args.spec), Path(args.destination), args.password))
    elif args.command == "compress-pdf":
        result.update(compress_pdf(Path(args.source), Path(args.destination), args.password, args.level, args.grayscale))
    elif args.command == "annotate-pdf":
        from pdf_annotate import annotate_pdf
        result.update(annotate_pdf(Path(args.spec), Path(args.source), Path(args.destination), args.password))
    elif args.command == "edit-inspect":
        from pdf_edit import inspect_page
        result.update(inspect_page(Path(args.source), args.page, args.password))
    elif args.command == "edit-fonts":
        from pdf_edit import list_fonts
        result.update(list_fonts())
    elif args.command == "edit-apply":
        from pdf_edit import apply_edits
        edited = apply_edits(json.loads(Path(args.spec).read_text(encoding="utf-8")), Path(args.source), Path(args.destination), args.password)
        result["notices"] = [notice(code, text) for code, text in edited.pop("noticePairs")]
        result.update(edited)
    elif args.command == "stamp-pdf":
        options = json.loads(args.options) if args.options else _legacy_stamp_options(args.watermark, args.watermark_image, args.watermark_position, args.watermark_count, args.watermark_size, args.watermark_opacity, args.watermark_angle, args.page_numbers)
        result.update(stamp_pdf(Path(args.source), Path(args.destination), options, args.password))
    elif args.command == "pdf-to-text":
        pdf_to_text(Path(args.source), Path(args.destination), args.format, args.password)
    elif args.command == "prepare-pdf":
        result.update(prepare_source_pdf(Path(args.source), Path(args.destination), Path(args.work_dir)))
    elif args.command == "com-worker":
        com_worker(args.engine, Path(args.source), Path(args.destination), Path(args.pid_file))
    elif args.command == "engine-status":
        result.update(engine_status())
    elif args.command == "pdf-to-images":
        pdf_to_images(Path(args.source), Path(args.destination), args.dpi, args.format, args.password)
    elif args.command == "pdf-to-word":
        result.update(pdf_to_word(Path(args.source), Path(args.destination), args.password, mode=args.mode, ocr=args.ocr))
    elif args.command == "ocr-document":
        extra = ocr_to_output(Path(args.source), Path(args.destination), args.format, args.password, args.min_confidence, args.merge_lines)
        result["notices"] = [notice("ocr", "内容通过 OCR 识别，可能存在识别错误；低置信度内容已标记。"), *extra]
    elif args.command == "pdf-to-excel":
        stats = pdf_to_excel(Path(args.source), Path(args.destination), args.password, args.min_confidence)
        notices = []
        if stats["ocrPages"]:
            notices.append(notice("ocr", f"{stats['ocrPages']} 页通过 OCR 识别，可能存在识别错误。"))
        if stats["lowConfidence"]:
            notices.append(notice("ocr-low-confidence", f"{stats['lowConfidence']} 个单元格置信度较低，已用黄色底色和批注标记，请人工核对。"))
        result["notices"] = notices
    elif args.command == "pdf-to-ppt":
        pdf_to_ppt(Path(args.source), Path(args.destination), args.password, args.dpi)
        result["notices"] = [notice("pdf-ppt", "图片型幻灯片：每页是一张图片，内容不可编辑。")]
    if _OCR_DROPPED:
        result["notices"] = [*(result.get("notices") or []), *_ocr_dropped_notices()]
    return result


if __name__ == "__main__":
    try:
        main()
    except progress.ConversionCancelled:
        print("CANCELLED", file=sys.stderr)
        raise SystemExit(progress.CANCEL_EXIT_CODE)
    except Exception as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        raise SystemExit(1)
