"""自研 PDF → Word（v0.7 P0-2）。

只用宽松许可库：pdfplumber / pdfminer.six（MIT）提取文字、坐标、字体、表格线；
pypdfium2（Apache-2.0 / BSD-3）读取字重与描边模式（识别“伪粗体”）并取出图片对象；
python-docx（MIT）生成 DOCX。

一级范围：段落、标题字号、粗体/斜体、图片、简单（有框线）表格、阅读顺序（含双栏）；
扫描页交给调用方提供的 OCR 回调。二级（多栏版式、页眉页脚、精确定位）不在本模块范围。

对外只有 convert()；converter.py 的 pdf_to_word 调用它，并负责密码校验、资源保护与质量提示。
"""
from __future__ import annotations

import ctypes
import math
import re
import statistics
from collections import Counter
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from typing import Callable, Iterable, Iterator

# ---------------------------------------------------------------------------
# 可调参数
# ---------------------------------------------------------------------------
SCANNED_PAGE_MAX_CHARS = 8          # 少于这么多可见字符的页面视为扫描页，走 OCR
MIN_IMAGE_POINTS = 18               # 小于此宽/高（pt）的图片视为装饰，跳过
IMAGE_TARGET_DPI = 150              # 图片写入 DOCX 时的目标分辨率
HEADING_RATIO = 1.15                # 字号 ≥ 正文 × 该比例 且较短的段落视为标题
HEADING_MAX_CHARS = 80
MAX_HEADING_LEVELS = 3
PAGE_SAMPLE = 40                    # 统计正文字号、页边距时抽样的页数
DEFAULT_MARGINS = {"left": 72.0, "right": 72.0, "top": 72.0, "bottom": 72.0}

LIGATURES = {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st"}
LIST_MARKER = re.compile(r"^\s*([•●○■□◆◇▪▶►*]|\(?\d{1,3}[.)、．](?!\d)|[（(][一二三四五六七八九十\d]{1,3}[)）]|[一二三四五六七八九十]{1,3}[、.．]|第[一二三四五六七八九十百\d]+[章节条部分篇])")
LEADER_LINE = re.compile(r"(\.{4,}|…{2,}|·{4,}|-{6,}|_{6,})\s*\d{1,4}\s*$")
PAGE_NUMBER = re.compile(r"^\s*(第\s*\d+\s*页(\s*[/，,]?\s*共\s*\d+\s*页)?|[-–—]?\s*\d{1,4}\s*[-–—]?|\d{1,4}\s*/\s*\d{1,4}|page\s+\d+(\s+of\s+\d+)?)\s*$", re.IGNORECASE)
_XML_UNSAFE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]")
_SURROGATES = re.compile("[\ud800-\udfff]")

FONT_FAMILIES = {
    "timesnewroman": "Times New Roman", "times": "Times New Roman", "arial": "Arial", "helvetica": "Arial",
    "calibri": "Calibri", "cambria": "Cambria", "couriernew": "Courier New", "courier": "Courier New",
    "georgia": "Georgia", "verdana": "Verdana", "tahoma": "Tahoma", "symbol": "Symbol", "wingdings": "Wingdings",
    "simsun": "宋体", "nsimsun": "新宋体", "stsong": "宋体", "stsongstd": "宋体", "songti": "宋体",
    "simhei": "黑体", "stheiti": "黑体", "heiti": "黑体", "fangsong": "仿宋", "fangsonggb2312": "仿宋_GB2312",
    "stfangsong": "仿宋", "kaiti": "楷体", "kaitigb2312": "楷体_GB2312", "stkaiti": "楷体",
    "microsoftyahei": "微软雅黑", "yahei": "微软雅黑", "dengxian": "等线", "lisu": "隶书", "youyuan": "幼圆",
    "msmincho": "MS Mincho", "msgothic": "MS Gothic", "malgungothic": "Malgun Gothic",
}
CJK_FAMILIES = {"宋体", "新宋体", "黑体", "仿宋", "仿宋_GB2312", "楷体", "楷体_GB2312", "微软雅黑", "等线", "隶书", "幼圆", "MS Mincho", "MS Gothic", "Malgun Gothic"}


def _xml_safe(text: str) -> str:
    """去掉 DOCX（XML）不接受的控制字符与孤立代理项；部分 PDF 的字体映射会产出这些字符。"""
    return _SURROGATES.sub("", _XML_UNSAFE.sub("", text))


def _is_cjk(character: str) -> bool:
    code = ord(character)
    return 0x2E80 <= code <= 0x9FFF or 0xF900 <= code <= 0xFAFF or 0xFF00 <= code <= 0xFFEF or 0x3000 <= code <= 0x303F or 0xAC00 <= code <= 0xD7AF


def font_family(fontname: str) -> str:
    """'BCDEEE+TimesNewRomanPS-BoldMT' → 'Times New Roman'；'#CB#CE#CC#E5' → '宋体'。"""
    name = (fontname or "").split("+", 1)[-1]
    if "#" in name:
        try:
            name = bytes.fromhex(name.replace("#", "")).decode("gbk")
        except (ValueError, UnicodeDecodeError):
            pass
    base = re.split(r"[,\-]", name)[0]
    base = re.sub(r"(PSMT|PS|MT|Std|Pro)$", "", base)
    key = re.sub(r"[\s_]+", "", base).lower()
    if key in FONT_FAMILIES:
        return FONT_FAMILIES[key]
    return base or "宋体"


def _name_is_bold(fontname: str) -> bool:
    return bool(re.search(r"bold|black|heavy|semibold|demibold|,b$", fontname or "", re.IGNORECASE))


def _name_is_italic(fontname: str) -> bool:
    return bool(re.search(r"italic|oblique|,i$|,bi$", fontname or "", re.IGNORECASE))


# ---------------------------------------------------------------------------
# 中间结构
# ---------------------------------------------------------------------------
@dataclass
class Span:
    text: str
    family: str
    size: float
    bold: bool
    italic: bool
    low: bool = False               # OCR 低置信度


@dataclass
class Line:
    x0: float
    x1: float
    top: float
    bottom: float
    spans: list[Span]
    size: float
    tabs: list[float] = field(default_factory=list)  # 制表符后片段的起始 x（无框表格列位置）

    @property
    def text(self) -> str:
        return "".join(span.text for span in self.spans)


@dataclass
class ImageItem:
    x0: float
    x1: float
    top: float
    bottom: float
    data: bytes


@dataclass
class TableItem:
    x0: float
    x1: float
    top: float
    bottom: float
    columns: list[float]            # 列边界 x（含左右边）
    rows: list[float]               # 行边界 top（含上下边）
    cells: list[tuple[int, int, int, int, str]]  # (行, 列, 跨行, 跨列, 文字)
    size: float


@dataclass
class PageResult:
    width: float
    height: float
    stream: list[object] = field(default_factory=list)   # 按阅读顺序排列的 Line / ImageItem / TableItem
    gutter: float | None = None                         # 双栏页的栏缝 x
    column_lefts: list[float] = field(default_factory=list)
    column_rights: list[float] = field(default_factory=list)
    ocr: bool = False
    # OCR 页：正文实际右边缘（页边距会被限制在 14–144pt，不能用来判断“这一行有没有写满”）
    fill_right: float | None = None


# ---------------------------------------------------------------------------
# 坐标：pdfium 使用 PDF 用户空间（左下原点）；pdfplumber 使用左上原点、相对 mediabox。
# ---------------------------------------------------------------------------
def _page_mapping(page) -> Callable[[float, float], tuple[float, float]] | None:
    """返回 PDF 用户空间 → pdfplumber 页面坐标的映射；旋转页（一级不处理）返回 None，跳过粗体/图片映射。"""
    rotation = int(getattr(page, "rotation", 0) or 0) % 360
    if rotation:
        return None
    box = getattr(page, "mediabox", None) or (0, 0, page.width, page.height)
    x_origin, y_origin = float(box[0]), float(box[1])
    height = float(box[3]) - float(box[1])

    def to_page(x: float, y: float) -> tuple[float, float]:
        return x - x_origin, height - (y - y_origin)

    return to_page


class _BoldIndex:
    """粗体识别：pdfium 提供字重与文本渲染模式（Word 导出的中文“伪粗体”= 填充 + 描边）。"""

    def __init__(self, pdfium_page, to_page: Callable[[float, float], tuple[float, float]]):
        import pypdfium2.raw as raw

        self.cells: dict[tuple[int, int], list[tuple[str, float, float, bool]]] = {}
        textpage = pdfium_page.get_textpage()
        try:
            left, right, bottom, top = ctypes.c_double(), ctypes.c_double(), ctypes.c_double(), ctypes.c_double()
            for index in range(textpage.count_chars()):
                code = raw.FPDFText_GetUnicode(textpage, index)
                if code <= 32 or code >= 0x110000:
                    continue
                weight = raw.FPDFText_GetFontWeight(textpage, index)
                obj = raw.FPDFText_GetTextObject(textpage, index)
                mode = raw.FPDFTextObj_GetTextRenderMode(obj) if obj else 0
                bold = weight >= 600 or mode in (2, 6)
                raw.FPDFText_GetCharBox(textpage, index, ctypes.byref(left), ctypes.byref(right), ctypes.byref(bottom), ctypes.byref(top))
                cx, cy = to_page((left.value + right.value) / 2, (bottom.value + top.value) / 2)
                self.cells.setdefault((int(cx // 4), int(cy // 4)), []).append((chr(code), cx, cy, bold))
        finally:
            textpage.close()

    def is_bold(self, char: dict) -> bool:
        cx = (char["x0"] + char["x1"]) / 2
        cy = (char["top"] + char["bottom"]) / 2
        best, best_distance = False, 4.0
        gx, gy = int(cx // 4), int(cy // 4)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for text, x, y, bold in self.cells.get((gx + dx, gy + dy), ()):
                    if text != char["text"]:
                        continue
                    distance = abs(x - cx) + abs(y - cy) * 0.5
                    if distance < best_distance:
                        best, best_distance = bold, distance
        return best


# ---------------------------------------------------------------------------
# 页面分析
# ---------------------------------------------------------------------------
def _char_style(char: dict, bold_index: _BoldIndex | None) -> tuple[str, float, bool, bool]:
    fontname = char.get("fontname") or ""
    bold = _name_is_bold(fontname) or (bold_index is not None and bold_index.is_bold(char))
    italic = _name_is_italic(fontname)
    matrix = char.get("matrix")
    if not italic and matrix and abs(matrix[3]) > 1e-6:
        italic = abs(matrix[2] / matrix[3]) > 0.12  # Word 伪斜体：文字矩阵带切变
    size = float(char.get("size") or 0) or float(char["bottom"] - char["top"])
    return font_family(fontname), round(size * 2) / 2, bold, italic


def _group_lines(chars: list[dict]) -> list[list[dict]]:
    """把字符按纵向重叠归为行，行内按 x 排序。"""
    rows: list[dict] = []
    for char in sorted(chars, key=lambda c: (round(c["top"], 1), c["x0"])):
        height = max(0.5, char["bottom"] - char["top"])
        for row in reversed(rows[-6:]):
            overlap = min(row["bottom"], char["bottom"]) - max(row["top"], char["top"])
            if overlap >= 0.5 * min(height, row["bottom"] - row["top"]):
                row["chars"].append(char)
                row["top"] = min(row["top"], char["top"])
                row["bottom"] = max(row["bottom"], char["bottom"])
                break
        else:
            rows.append({"top": char["top"], "bottom": char["bottom"], "chars": [char]})
    rows.sort(key=lambda row: row["top"])
    return [sorted(row["chars"], key=lambda c: c["x0"]) for row in rows]


def _separator(previous: dict, char: dict, text: str, unit: float, tab_gap: float = 1.6) -> str:
    gap = char["x0"] - previous["x1"]
    if gap > tab_gap * unit:
        return "\t"
    cjk_pair = _is_cjk(text[0]) and _is_cjk(previous["text"][-1])
    if gap > (0.6 if cjk_pair else 0.22) * unit:
        return " "
    return ""


def _build_line(chars: list[dict], bold_index: _BoldIndex | None, tab_gap: float = 1.6) -> Line:
    spans: list[Span] = []
    tabs: list[float] = []
    previous = None
    for char in chars:
        text = LIGATURES.get(char["text"], char["text"])
        if not text.strip():
            continue  # 空格由坐标间距重新推断，避免重复空格
        family, size, bold, italic = _char_style(char, bold_index)
        separator = _separator(previous, char, text, max(size, 4.0), tab_gap) if previous is not None else ""
        if separator == "\t":
            tabs.append(char["x0"])
        if spans and (spans[-1].family, spans[-1].size, spans[-1].bold, spans[-1].italic) == (family, size, bold, italic):
            spans[-1].text += separator + text
        else:
            if separator and spans:
                spans[-1].text += separator
            spans.append(Span(text, family, size, bold, italic))
        previous = char
    visible = [c for c in chars if c["text"].strip()]
    sizes = [span.size for span in spans for _ in span.text]
    return Line(
        x0=min(c["x0"] for c in visible), x1=max(c["x1"] for c in visible),
        top=min(c["top"] for c in visible), bottom=max(c["bottom"] for c in visible),
        spans=spans, size=statistics.median(sizes) if sizes else 10.0, tabs=tabs,
    )


def _plain_line(chars: list[dict]) -> str:
    out = ""
    previous = None
    for char in chars:
        text = LIGATURES.get(char["text"], char["text"])
        if not text.strip():
            continue
        if previous is not None:
            separator = _separator(previous, char, text, max(4.0, float(char.get("size") or 10)))
            out += " " if separator else ""
        out += text
        previous = char
    return out.strip()


def _find_gutter(rows: list[list[dict]], width: float) -> float | None:
    """在页面中部寻找贯穿多行的空白竖缝；找到即按双栏处理。返回栏缝中线 x。"""
    if len(rows) < 8:
        return None
    step = 2.0
    start, end = width * 0.3, width * 0.7
    count = int((end - start) / step) + 1
    coverage = [0] * count

    def cover(x0: float, x1: float) -> None:
        first = max(0, int(math.ceil((x0 - start) / step)))
        last = min(count - 1, int((x1 - start) / step))
        for index in range(first, last + 1):
            coverage[index] += 1

    total = 0
    for row in rows:
        visible = [c for c in row if c["text"].strip()]
        total += len(visible)
        for c in visible:
            cover(c["x0"] - 1, c["x1"] + 1)
        # 词间小空隙（< 1.5 字号）也算覆盖，避免把单栏文字的字距当作栏缝
        for a, b in zip(visible, visible[1:]):
            gap = b["x0"] - a["x1"]
            if 0 < gap < 1.5 * max(4.0, float(a.get("size") or 10)):
                cover(a["x1"], b["x0"])
    best = min(range(count), key=lambda i: (coverage[i], abs(i - count / 2)))
    if coverage[best] > max(2, total * 0.01):
        return None
    lo = hi = best
    while lo > 0 and coverage[lo - 1] <= coverage[best]:
        lo -= 1
    while hi < count - 1 and coverage[hi + 1] <= coverage[best]:
        hi += 1
    middle = start + (lo + hi) / 2 * step

    def widths(side: str) -> list[float]:
        values = []
        for row in rows:
            part = [c for c in row if c["text"].strip() and ((c["x1"] <= middle) if side == "left" else (c["x0"] >= middle))]
            if part:
                values.append(max(c["x1"] for c in part) - min(c["x0"] for c in part))
        return values

    left, right = widths("left"), widths("right")
    if len(left) < 5 or len(right) < 5:
        return None
    # 两侧都要是“成段文字”的宽度，排除无框表格的窄列
    if statistics.median(left) < width * 0.25 or statistics.median(right) < width * 0.25:
        return None
    return middle


def _encode_image(image) -> bytes:
    buffer = BytesIO()
    if image.mode in ("RGBA", "LA", "PA") or (image.mode == "P" and "transparency" in image.info):
        image.convert("RGBA").save(buffer, "PNG", optimize=True)
        return buffer.getvalue()
    rgb = image.convert("RGB")
    if rgb.getcolors(maxcolors=256) is not None:
        rgb.save(buffer, "PNG", optimize=True)  # 线稿、图表：PNG 更清晰也更小
    else:
        rgb.save(buffer, "JPEG", quality=85, optimize=True)
    return buffer.getvalue()


def _page_images(pdfium_page, to_page, page_size: tuple[float, float], has_text: bool, check_pixels: Callable[[int], None] | None) -> list[ImageItem]:
    import pypdfium2.raw as raw
    from PIL import Image

    items: list[ImageItem] = []
    try:
        objects = list(pdfium_page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=4))
    except Exception:
        return items
    page_area = page_size[0] * page_size[1]
    for image_object in objects:
        try:
            bounds = getattr(image_object, "get_bounds", None) or image_object.get_pos  # pypdfium2 5.x 改名为 get_bounds
            left, bottom, right, top = bounds()
        except Exception:
            continue
        ax, ay = to_page(left, bottom)
        bx, by = to_page(right, top)
        x0, x1 = max(0.0, min(ax, bx)), min(page_size[0], max(ax, bx))
        y_top, y_bottom = max(0.0, min(ay, by)), min(page_size[1], max(ay, by))
        width, height = x1 - x0, y_bottom - y_top
        if width < MIN_IMAGE_POINTS or height < MIN_IMAGE_POINTS:
            continue
        if has_text and width * height > page_area * 0.85:
            continue  # 有文字页面上的整页底图（背景/水印），不重复写入
        try:
            pixel_width, pixel_height = image_object.get_px_size()
            if check_pixels:
                check_pixels(int(pixel_width) * int(pixel_height) * 4)
            bitmap = image_object.get_bitmap(render=True)
            image = bitmap.to_pil()
        except Exception:
            continue
        if image.width < 2 or image.height < 2:
            continue
        target_width = max(1, int(width / 72 * IMAGE_TARGET_DPI))
        if image.width > target_width * 1.2:
            image = image.resize((target_width, max(1, round(image.height * target_width / image.width))), Image.LANCZOS)
        items.append(ImageItem(x0, x1, y_top, y_bottom, _encode_image(image)))
    return items


def _is_white(color) -> bool:
    if color is None:
        return True
    values = [float(v) for v in color] if isinstance(color, (list, tuple)) else [float(color)]
    if len(values) == 4:  # CMYK
        return all(v < 0.03 for v in values)
    return all(v > 0.97 for v in values)


def _vector_figures(page, tables: list[TableItem], chars: list[dict]) -> list[tuple[float, float, float, float]]:
    """把成簇的矢量图形（流程图、示意图等）识别为图形区域，整体渲染成图片。

    排除：整页边框、表格内的线、白色底块、零散的下划线/分隔线（簇内对象太少）、以文字为主的边框。
    """
    width, height = float(page.width), float(page.height)
    boxes: list[list[float]] = []
    curves = 0
    for obj in [*page.rects, *page.lines, *page.curves]:
        x0, top, x1, bottom = float(obj["x0"]), float(obj["top"]), float(obj["x1"]), float(obj["bottom"])
        if x1 - x0 > width * 0.8 and bottom - top > height * 0.6:
            continue  # 页面外框
        cx, cy = (x0 + x1) / 2, (top + bottom) / 2
        if any(t.x0 - 2 <= cx <= t.x1 + 2 and t.top - 2 <= cy <= t.bottom + 2 for t in tables):
            continue
        if obj.get("object_type") == "rect" and not obj.get("stroke") and _is_white(obj.get("non_stroking_color")):
            continue
        boxes.append([x0, top, x1, bottom, 1, 1 if obj.get("object_type") == "curve" else 0])
        curves += obj.get("object_type") == "curve"
    if not boxes:
        return []
    # 相互接近（4pt 内）的对象合并成簇
    merged = True
    while merged and len(boxes) > 1:
        merged = False
        boxes.sort(key=lambda b: (b[1], b[0]))
        result: list[list[float]] = []
        for box in boxes:
            for other in result:
                if box[0] <= other[2] + 4 and other[0] <= box[2] + 4 and box[1] <= other[3] + 4 and other[1] <= box[3] + 4:
                    other[0], other[1] = min(other[0], box[0]), min(other[1], box[1])
                    other[2], other[3] = max(other[2], box[2]), max(other[3], box[3])
                    other[4] += box[4]
                    other[5] += box[5]
                    merged = True
                    break
            else:
                result.append(box)
        boxes = result
    figures = []
    for x0, top, x1, bottom, count, curve_count in boxes:
        w, h = x1 - x0, bottom - top
        if w < 36 or h < 24 or (count < 4 and not curve_count):
            continue
        inside = [c for c in chars if x0 <= (c["x0"] + c["x1"]) / 2 <= x1 and top <= (c["top"] + c["bottom"]) / 2 <= bottom]
        ink = sum((c["x1"] - c["x0"]) * (c["bottom"] - c["top"]) for c in inside)
        if ink > w * h * 0.3:
            continue  # 文字为主（带边框的段落、文本框），按文字处理
        figures.append((max(0.0, x0 - 2), max(0.0, top - 2), min(width, x1 + 2), min(height, bottom + 2)))
    return figures


def _render_region(pdfium_page, page_size: tuple[float, float], region: tuple[float, float, float, float], check_pixels: Callable[[int], None] | None) -> bytes | None:
    x0, top, x1, bottom = region
    width, height = page_size
    scale = IMAGE_TARGET_DPI / 72
    if check_pixels:
        check_pixels(int((x1 - x0) * scale * (bottom - top) * scale * 4))
    try:
        bitmap = pdfium_page.render(scale=scale, crop=(x0, height - bottom, width - x1, top))
        return _encode_image(bitmap.to_pil())
    except Exception:
        return None


def _dedupe(edges: list[float], tolerance: float = 2.0) -> list[float]:
    result: list[float] = []
    for edge in sorted(edges):
        if not result or edge - result[-1] > tolerance:
            result.append(edge)
    return result


def _edge_index(edges: list[float], value: float) -> int:
    return min(range(len(edges)), key=lambda i: abs(edges[i] - value))


def _page_tables(page, chars: list[dict]) -> tuple[list[TableItem], set[int]]:
    """只识别有框线的表格（一级“简单表格”）；返回表格与已归入表格的字符 id。"""
    if len(page.edges) < 4:
        return [], set()
    try:
        found = page.find_tables()
    except Exception:
        return [], set()
    tables: list[TableItem] = []
    used: set[int] = set()
    for table in found:
        cells = [cell for cell in table.cells if cell]
        x_edges = _dedupe([c[0] for c in cells] + [c[2] for c in cells])
        y_edges = _dedupe([c[1] for c in cells] + [c[3] for c in cells])
        if len(cells) < 2 or len(x_edges) < 2 or len(y_edges) < 2:
            continue
        x0, top, x1, bottom = table.bbox
        inside = [c for c in chars if id(c) not in used and x0 - 1 <= (c["x0"] + c["x1"]) / 2 <= x1 + 1 and top - 1 <= (c["top"] + c["bottom"]) / 2 <= bottom + 1]
        if not any(c["text"].strip() for c in inside) and len(cells) < 4:
            continue  # 只是几条装饰线
        layout: list[tuple[int, int, int, int, str]] = []
        sizes: list[float] = []
        for cell in cells:
            column, row = _edge_index(x_edges, cell[0]), _edge_index(y_edges, cell[1])
            column_span = max(1, _edge_index(x_edges, cell[2]) - column)
            row_span = max(1, _edge_index(y_edges, cell[3]) - row)
            members = [c for c in inside if id(c) not in used and cell[0] - 0.5 <= (c["x0"] + c["x1"]) / 2 <= cell[2] + 0.5 and cell[1] - 0.5 <= (c["top"] + c["bottom"]) / 2 <= cell[3] + 0.5]
            used.update(id(member) for member in members)
            sizes.extend(float(m.get("size") or 10) for m in members if m["text"].strip())
            text = "\n".join(_plain_line(row_chars) for row_chars in _group_lines(members)) if members else ""
            layout.append((row, column, row_span, column_span, text.strip()))
        used.update(id(c) for c in inside)
        tables.append(TableItem(x0, x1, top, bottom, x_edges, y_edges, layout, round(statistics.median(sizes) * 2) / 2 if sizes else 10.0))
    return tables, used


def _percentile(values: list[float], fraction: float, default: float) -> float:
    if not values:
        return default
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, int(len(ordered) * fraction)))]


def analyze_page(
    page, pdfium_page, margins: dict[str, float], check_pixels: Callable[[int], None] | None = None,
    *, text_only: bool = False,
) -> PageResult:
    """把一页整理成按阅读顺序排列的行/图片/表格流。"""
    width, height = float(page.width), float(page.height)
    result = PageResult(width, height)
    to_page = _page_mapping(page)

    chars = [c for c in page.chars if c.get("upright", True) and c.get("text")]  # 非水平文字（斜向水印等）不进正文
    visible = [c for c in chars if c["text"].strip()]
    bold_index = None
    if pdfium_page is not None and visible and to_page is not None:
        try:
            bold_index = _BoldIndex(pdfium_page, to_page)
        except Exception:
            bold_index = None

    tables, used = _page_tables(page, chars)
    flow_chars = [c for c in visible if id(c) not in used]
    images: list[ImageItem] = []
    if not text_only and pdfium_page is not None and to_page is not None:
        images = _page_images(pdfium_page, to_page, (width, height), bool(visible), check_pixels)
        for region in _vector_figures(page, tables, flow_chars):
            data = _render_region(pdfium_page, (width, height), region, check_pixels)
            if data is None:
                continue
            x0, top, x1, bottom = region
            # 图形区域内的文字与图片已包含在渲染结果中，不再重复写入
            flow_chars = [c for c in flow_chars if not (x0 <= (c["x0"] + c["x1"]) / 2 <= x1 and top <= (c["top"] + c["bottom"]) / 2 <= bottom)]
            images = [i for i in images if not (x0 - 1 <= i.x0 and i.x1 <= x1 + 1 and top - 1 <= i.top and i.bottom <= bottom + 1)]
            images.append(ImageItem(x0, x1, top, bottom, data))

    rows = _group_lines(flow_chars)
    # 去掉页眉页脚区的纯页码（一级不还原页眉页脚，避免页码混入正文）
    band = height * 0.08
    rows = [row for row in rows if not ((min(c["top"] for c in row) < band or max(c["bottom"] for c in row) > height - band) and PAGE_NUMBER.match(_plain_line(row)))]

    gutter = _find_gutter(rows, width)
    # 文字模式保留紧凑无框表格的列分隔，不继承布局模式的定位制表位。
    tab_gap = 1.25 if text_only else 1.6
    if gutter is None:
        stream: list[object] = [_build_line(row, bold_index, tab_gap) for row in rows]
        stream.extend(images)
        stream.extend(tables)
        stream.sort(key=lambda item: (item.top, item.x0))
        result.stream = stream
        result.column_lefts = [margins["left"]]
        result.column_rights = [width - margins["right"]]
        return result

    result.gutter = gutter
    full: list[object] = []
    left: list[object] = []
    right: list[object] = []
    for row in rows:
        if any(c["x0"] < gutter - 1 and c["x1"] > gutter + 1 for c in row):
            full.append(_build_line(row, bold_index, tab_gap))
            continue
        left_part = [c for c in row if (c["x0"] + c["x1"]) / 2 < gutter]
        right_part = [c for c in row if (c["x0"] + c["x1"]) / 2 >= gutter]
        if left_part:
            left.append(_build_line(left_part, bold_index, tab_gap))
        if right_part:
            right.append(_build_line(right_part, bold_index, tab_gap))
    for item in [*images, *tables]:
        if item.x0 < gutter - 1 and item.x1 > gutter + 1:
            full.append(item)
        else:
            (left if item.x1 <= gutter + 1 else right).append(item)
    # 跨栏的行/图片/表格把页面切成若干带；每一带内先左栏后右栏
    full.sort(key=lambda item: item.top)
    left.sort(key=lambda item: (item.top, item.x0))
    right.sort(key=lambda item: (item.top, item.x0))
    stream = []
    previous = -math.inf
    for boundary_item in [*full, None]:
        boundary = boundary_item.top if boundary_item is not None else math.inf
        stream.extend(item for item in left if previous <= item.top < boundary)
        stream.extend(item for item in right if previous <= item.top < boundary)
        if boundary_item is not None:
            stream.append(boundary_item)
        previous = boundary
    result.stream = stream
    result.column_lefts = [margins["left"], _percentile([i.x0 for i in right if isinstance(i, Line)], 0.1, gutter)]
    result.column_rights = [_percentile([i.x1 for i in left if isinstance(i, Line)], 0.9, gutter), width - margins["right"]]
    return result


def ocr_page_result(page_size: tuple[float, float], image_size: tuple[int, int], records: list[dict], min_confidence: float) -> PageResult:
    """OCR 识别记录 → 行流；低置信度的片段在写入时高亮。"""
    width, height = page_size
    scale_x, scale_y = width / max(1, image_size[0]), height / max(1, image_size[1])
    result = PageResult(width, height, ocr=True)
    items: list[Line] = []
    for record in records:
        text = str(record.get("text") or "").strip()
        if not text:
            continue
        box = record["box"]
        x0, x1 = min(p[0] for p in box) * scale_x, max(p[0] for p in box) * scale_x
        top, bottom = min(p[1] for p in box) * scale_y, max(p[1] for p in box) * scale_y
        # 字号取识别框左边的长度（倾斜扫描时外接矩形会偏高）；点序为 左上、右上、右下、左下
        edge = math.dist(box[0], box[3]) * scale_y if len(box) >= 4 else (bottom - top)
        size = max(7.0, min(28.0, round(min(edge, bottom - top) * 0.75 * 2) / 2))
        low = float(record.get("score", 1.0)) < min_confidence
        items.append(Line(x0, x1, top, bottom, [Span(text, "", size, False, False, low)], size))
    items.sort(key=lambda line: (line.top, line.x0))
    merged: list[Line] = []
    for line in items:
        if merged:
            last = merged[-1]
            overlap = min(last.bottom, line.bottom) - max(last.top, line.top)
            if overlap > 0.5 * min(last.bottom - last.top, line.bottom - line.top) and line.x0 >= last.x1 - 2:
                separator = "\t" if line.x0 - last.x1 > 2 * line.size else " "
                span = line.spans[0]
                last.spans.append(Span(separator + span.text, "", span.size, False, False, span.low))
                last.x1, last.bottom = max(last.x1, line.x1), max(last.bottom, line.bottom)
                continue
        merged.append(line)
    result.stream = list(merged)
    result.column_lefts = [_percentile([line.x0 for line in merged], 0.1, 72.0)]
    result.column_rights = [_percentile([line.x1 for line in merged], 0.9, width - 72.0)]
    return result


# ---------------------------------------------------------------------------
# 段落组装
# ---------------------------------------------------------------------------
@dataclass
class Paragraph:
    lines: list[Line]
    column: int
    left: float
    right: float

    @property
    def top(self) -> float:
        return self.lines[0].top

    @property
    def bottom(self) -> float:
        return self.lines[-1].bottom

    @property
    def x0(self) -> float:
        return min(line.x0 for line in self.lines)

    @property
    def size(self) -> float:
        sizes = [span.size for line in self.lines for span in line.spans for _ in span.text]
        return statistics.median(sizes) if sizes else self.lines[0].size

    @property
    def text(self) -> str:
        return "".join(line.text for line in self.lines)


def _column_of(item, page: PageResult) -> int:
    if page.gutter is None:
        return 0
    if item.x1 <= page.gutter + 1:
        return 0
    if item.x0 >= page.gutter - 1:
        return 1
    return -1  # 跨栏


def _bounds_for(column: int, page: PageResult) -> tuple[float, float]:
    if column < 0 or len(page.column_lefts) < 2:
        return page.column_lefts[0], page.column_rights[-1]
    return page.column_lefts[column], page.column_rights[column]


def assemble(page: PageResult, *, separate_tabbed_lines: bool = False) -> list[object]:
    """把行流合成段落；图片和表格原样保留在流中。"""
    output: list[object] = []
    stream = page.stream
    gaps = [b.top - a.bottom for a, b in zip(stream, stream[1:]) if isinstance(a, Line) and isinstance(b, Line) and 0 <= b.top - a.bottom < 1.5 * a.size]
    typical_gap = statistics.median(gaps) if gaps else 3.0
    current: Paragraph | None = None
    for item in stream:
        if not isinstance(item, Line):
            if current:
                output.append(current)
                current = None
            output.append(item)
            continue
        column = _column_of(item, page)
        left, right = _bounds_for(column, page)
        if current is None:
            current = Paragraph([item], column, left, right)
            continue
        last = current.lines[-1]
        unit = max(4.0, item.size)
        gap = item.top - last.bottom
        # “上一行没写满”：OCR 页用正文实际右边缘，并放宽到正文宽度的 12%（英文左对齐时行尾参差）
        fill_right = page.fill_right if page.fill_right is not None else current.right
        short_line = 2.5 * unit if not page.ocr else max(2.5 * unit, 0.12 * max(1.0, fill_right - current.left))
        last_bold = all(span.bold for span in last.spans)
        item_bold = all(span.bold for span in item.spans)
        starts_new = (
            column != current.column
            or (separate_tabbed_lines and ("\t" in last.text or "\t" in item.text))
            or gap > typical_gap + 0.45 * unit
            or gap < -0.5 * unit
            or abs(item.size - last.size) > 1.0
            or item.x0 > last.x0 + 1.2 * unit                    # 新段首行缩进
            or last.x1 < fill_right - short_line                 # 上一行没写满：段落结束
            or bool(LIST_MARKER.match(item.text))
            or bool(LEADER_LINE.search(last.text))                # 目录条目（引导点 + 页码）各自成段
            or (last_bold != item_bold and min(len(last.text), len(item.text)) < 40)
        )
        if starts_new:
            output.append(current)
            current = Paragraph([item], column, left, right)
        else:
            current.lines.append(item)
    if current:
        output.append(current)
    return output


# ---------------------------------------------------------------------------
# DOCX 写入
# ---------------------------------------------------------------------------
class DocxWriter:
    def __init__(self, profile: dict[str, object], *, text_only: bool = False):
        from docx import Document
        from docx.shared import Pt, RGBColor

        self.Pt = Pt
        self.document = Document()
        self.body_size = float(profile["body_size"])
        self.body_leading = profile.get("body_leading")
        self.cjk_family = str(profile["cjk_family"])
        self.heading_sizes = list(profile["heading_sizes"])  # type: ignore[arg-type]
        self.text_only = text_only
        if not text_only:
            normal = self.document.styles["Normal"]
            normal.font.size = Pt(self.body_size)
            self._set_font(normal.element, str(profile["body_family"]))
            normal.paragraph_format.space_after = Pt(0)
            normal.paragraph_format.space_before = Pt(0)
            for level in range(1, MAX_HEADING_LEVELS + 1):
                style = self.document.styles[f"Heading {level}"]
                style.font.color.rgb = RGBColor(0, 0, 0)
                style.font.italic = False
                style.paragraph_format.space_before = Pt(0)
                style.paragraph_format.space_after = Pt(0)
                self._set_font(style.element, str(profile["body_family"]))
        self.started = False
        self.section_size: tuple[int, int] | None = None
        self.pending_page_break = False
        self.stats = {"paragraphs": 0, "headings": 0, "tables": 0, "images": 0, "lowConfidence": 0}

    def _set_font(self, element, family: str) -> None:
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        rpr = element.get_or_add_rPr()
        fonts = rpr.find(qn("w:rFonts"))
        if fonts is None:
            fonts = OxmlElement("w:rFonts")
            rpr.insert(0, fonts)
        for attribute in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
            fonts.attrib.pop(qn(attribute), None)
        fonts.set(qn("w:ascii"), family)
        fonts.set(qn("w:hAnsi"), family)
        fonts.set(qn("w:eastAsia"), family if family in CJK_FAMILIES else self.cjk_family)

    def start_page(self, width: float, height: float, margins: dict[str, float]) -> None:
        if self.text_only:
            return
        from docx.enum.section import WD_ORIENT, WD_SECTION

        Pt = self.Pt
        size = (round(width), round(height))
        if self.started and self.section_size and abs(size[0] - self.section_size[0]) <= 4 and abs(size[1] - self.section_size[1]) <= 4:
            # 同尺寸的下一页不强制分页：Word 中字体替换、行距取整会让内容略多于原页，
            # 强制分页会产生大量近乎空白的页；改为连续排版，只在纸张尺寸/方向变化时分节。
            return
        section = self.document.sections[0] if not self.started else self.document.add_section(WD_SECTION.NEW_PAGE)
        section.orientation = WD_ORIENT.LANDSCAPE if width > height else WD_ORIENT.PORTRAIT
        section.page_width, section.page_height = Pt(width), Pt(height)
        section.left_margin, section.right_margin = Pt(margins["left"]), Pt(margins["right"])
        section.top_margin, section.bottom_margin = Pt(margins["top"]), Pt(margins["bottom"])
        section.header_distance = Pt(min(36.0, margins["top"] / 2))
        section.footer_distance = Pt(min(36.0, margins["bottom"] / 2))
        self.section_size = size
        self.pending_page_break = False
        self.started = True

    def _new_paragraph(self, style: str | None = None):
        paragraph = self.document.add_paragraph(style=style)
        if self.pending_page_break:
            paragraph.paragraph_format.page_break_before = True
            self.pending_page_break = False
        return paragraph

    def heading_level(self, paragraph: Paragraph) -> int:
        if len(paragraph.text) > HEADING_MAX_CHARS or not self.heading_sizes:
            return 0
        size = paragraph.size
        if size < self.body_size * HEADING_RATIO:
            return 0
        for level, threshold in enumerate(self.heading_sizes, 1):
            if size >= threshold - 0.6:
                return level
        return len(self.heading_sizes)

    def add_paragraph(self, paragraph: Paragraph, space_before: float) -> None:
        level = 0 if any(span.low for line in paragraph.lines for span in line.spans) else self.heading_level(paragraph)
        if self.text_only and any("\t" in line.text for line in paragraph.lines):
            level = 0
        out = self._new_paragraph(f"Heading {level}" if level else None)
        if not self.text_only:
            self._format_layout_paragraph(out, paragraph, space_before, level)
        self._write_runs(out, paragraph.lines, level)
        self.stats["paragraphs"] += 1
        if level:
            self.stats["headings"] += 1

    def _format_layout_paragraph(self, out, paragraph: Paragraph, space_before: float, level: int) -> None:
        from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING

        Pt = self.Pt
        fmt = out.paragraph_format
        fmt.space_before = Pt(max(0.0, min(space_before, 72.0)))
        fmt.space_after = Pt(0)
        lines = paragraph.lines
        unit = max(4.0, paragraph.size)
        width = paragraph.right - paragraph.left
        leading = None
        if len(lines) >= 2:
            body_left = min(line.x0 for line in lines[1:])
            leading = statistics.median(b.top - a.top for a, b in zip(lines, lines[1:]))
            if body_left - paragraph.left > 0.5 * unit:
                fmt.left_indent = Pt(body_left - paragraph.left)
            first = lines[0].x0 - body_left
            if abs(first) > 0.5 * unit:
                fmt.first_line_indent = Pt(first)
            full_lines = sum(1 for line in lines[:-1] if line.x1 >= paragraph.right - 1.0 * unit)
            if full_lines >= max(1.0, (len(lines) - 1) * 0.6):
                fmt.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        else:
            line = lines[0]
            center = (line.x0 + line.x1) / 2
            if abs(center - (paragraph.left + paragraph.right) / 2) < width * 0.06 and line.x0 - paragraph.left > 3 * unit:
                fmt.alignment = WD_ALIGN_PARAGRAPH.CENTER
            elif line.x1 >= paragraph.right - 2 and line.x0 > paragraph.left + width * 0.5:
                fmt.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            elif line.x0 - paragraph.left > 0.5 * unit:
                fmt.left_indent = Pt(line.x0 - paragraph.left)
            if line.tabs and fmt.alignment is None:
                # 无框表格：按 PDF 中各列的起始位置设置制表位，列保持对齐
                indent = max(0.0, line.x0 - paragraph.left) if line.x0 - paragraph.left > 0.5 * unit else 0.0
                for stop in line.tabs:
                    if stop - paragraph.left > indent:
                        fmt.tab_stops.add_tab_stop(Pt(stop - paragraph.left))
        if leading and paragraph.size * 1.05 <= leading < paragraph.size * 3.5:
            fmt.line_spacing_rule = WD_LINE_SPACING.EXACTLY
            fmt.line_spacing = Pt(round(leading * 2) / 2)
        elif self.body_leading and not level and abs(paragraph.size - self.body_size) < 1.0:
            fmt.line_spacing_rule = WD_LINE_SPACING.EXACTLY
            fmt.line_spacing = Pt(float(self.body_leading))

    def _write_runs(self, out, lines: list[Line], level: int) -> None:
        from docx.enum.text import WD_COLOR_INDEX

        for index, line in enumerate(lines):
            if index:
                previous, current = lines[index - 1].text, line.text
                if previous.endswith("-") and len(previous) > 1 and previous[-2].isalpha() and current[:1].islower():
                    if out.runs and out.runs[-1].text.endswith("-"):
                        out.runs[-1].text = out.runs[-1].text[:-1]
                elif previous and current and not (_is_cjk(previous[-1]) or _is_cjk(current[0])):
                    out.add_run(" ")
            for span in line.spans:
                run = out.add_run(_xml_safe(span.text))
                if not self.text_only:
                    if span.family:
                        self._set_font(run._element, span.family)
                    run.font.size = self.Pt(span.size)
                if span.bold or (level and not self.text_only):
                    run.font.bold = span.bold
                if span.italic:
                    run.font.italic = True
                if span.low:
                    run.font.highlight_color = WD_COLOR_INDEX.YELLOW
                    self.stats["lowConfidence"] += 1

    def add_skipped_scan(self, number: int) -> None:
        self._new_paragraph().add_run(f"[第 {number} 页为扫描页，已跳过 OCR]")
        self.stats["paragraphs"] += 1

    def add_table_text(self, item: TableItem) -> None:
        rows, columns = len(item.rows) - 1, len(item.columns) - 1
        if rows < 1 or columns < 1:
            return
        # 合并单元格只在左上角写文字，保留覆盖位置的空字段。
        cells = {(row, column): " ".join(_xml_safe(text).split())
                 for row, column, _, _, text in item.cells}
        for row in range(rows):
            line = "\t".join(cells.get((row, column), "") for column in range(columns))
            self._new_paragraph().add_run(line)
            self.stats["paragraphs"] += 1

    def add_image(self, item: ImageItem, space_before: float, left: float, right: float) -> None:
        from docx.enum.text import WD_ALIGN_PARAGRAPH

        Pt = self.Pt
        out = self._new_paragraph()
        fmt = out.paragraph_format
        fmt.space_before = Pt(max(0.0, min(space_before, 72.0)))
        width = min(item.x1 - item.x0, max(36.0, right - left))
        center = (item.x0 + item.x1) / 2
        if abs(center - (left + right) / 2) < (right - left) * 0.08:
            fmt.alignment = WD_ALIGN_PARAGRAPH.CENTER
        elif item.x0 - left > 4:
            fmt.left_indent = Pt(min(item.x0 - left, max(0.0, right - left - width)))
        out.add_run().add_picture(BytesIO(item.data), width=Pt(width))
        self.stats["images"] += 1

    def add_table(self, item: TableItem, space_before: float, left: float) -> None:
        from docx.enum.table import WD_TABLE_ALIGNMENT
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        Pt = self.Pt
        rows, columns = len(item.rows) - 1, len(item.columns) - 1
        if rows < 1 or columns < 1:
            return
        if self.pending_page_break or space_before > self.body_size:
            spacer = self._new_paragraph()
            spacer.paragraph_format.space_before = Pt(max(0.0, min(space_before - self.body_size, 48.0)))
        table = self.document.add_table(rows=rows, cols=columns)
        table.style = self.document.styles["Table Grid"]
        table.autofit = False
        table.alignment = WD_TABLE_ALIGNMENT.LEFT
        indent = item.x0 - left
        if abs(indent) > 2:
            node = OxmlElement("w:tblInd")
            node.set(qn("w:w"), str(int(indent * 20)))
            node.set(qn("w:type"), "dxa")
            # OOXML 规定 tblPr 子元素顺序；tblInd 必须在 tblBorders/tblLayout/tblLook 之前，否则 Word 判定文件损坏
            tbl_pr = table._tbl.tblPr
            later = [child for child in tbl_pr if child.tag in {qn(name) for name in ("w:tblBorders", "w:shd", "w:tblLayout", "w:tblCellMar", "w:tblLook", "w:tblCaption", "w:tblDescription")}]
            if later:
                later[0].addprevious(node)
            else:
                tbl_pr.append(node)
        widths = [item.columns[i + 1] - item.columns[i] for i in range(columns)]
        for index, column in enumerate(table._tbl.tblGrid.findall(qn("w:gridCol"))):
            column.set(qn("w:w"), str(int(widths[index] * 20)))
        for row_index, row in enumerate(table.rows):
            row.height = Pt(max(8.0, item.rows[row_index + 1] - item.rows[row_index]))
            for index, cell in enumerate(row.cells):
                cell.width = Pt(widths[index])
        occupied: set[tuple[int, int]] = set()
        for row, column, row_span, column_span, text in sorted(item.cells):
            if (row, column) in occupied or row >= rows or column >= columns:
                continue
            last_row, last_column = min(rows - 1, row + row_span - 1), min(columns - 1, column + column_span - 1)
            cell = table.cell(row, column)
            if (last_row, last_column) != (row, column):
                try:
                    cell = cell.merge(table.cell(last_row, last_column))
                except Exception:
                    pass
            occupied.update((r, c) for r in range(row, last_row + 1) for c in range(column, last_column + 1))
            for paragraph in cell.paragraphs[1:]:
                paragraph._element.getparent().remove(paragraph._element)
            for part_index, part in enumerate(text.split("\n") if text else [""]):
                paragraph = cell.paragraphs[0] if part_index == 0 else cell.add_paragraph()
                paragraph.add_run(_xml_safe(part)).font.size = Pt(item.size)
        # 表格后紧跟一个极矮的空段落，避免相邻表格在 Word 中粘连成一个
        tail = self.document.add_paragraph()
        tail.paragraph_format.line_spacing = Pt(2)
        self.stats["tables"] += 1

    def save(self, destination: Path) -> None:
        self.document.save(str(destination))


# ---------------------------------------------------------------------------
# 文档统计（正文字号、标题字号、页边距、行距）
# ---------------------------------------------------------------------------
def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _document_profile(document) -> dict[str, object]:
    size_counter: Counter[float] = Counter()
    family_counter: Counter[str] = Counter()
    cjk_counter: Counter[str] = Counter()
    edges: dict[tuple[int, int], dict[str, list[float]]] = {}
    leadings: list[float] = []
    pages = document.pages
    indexes = list(range(len(pages)))
    if len(indexes) > PAGE_SAMPLE:
        step = len(indexes) / PAGE_SAMPLE
        indexes = sorted({int(i * step) for i in range(PAGE_SAMPLE)})
    for index in indexes:
        page = pages[index]
        chars = [c for c in page.chars if c.get("upright", True) and c.get("text", "").strip()]
        width, height = float(page.width), float(page.height)
        for char in chars:
            size_counter[round(float(char.get("size") or 0) * 2) / 2] += 1
            family = font_family(char.get("fontname") or "")
            family_counter[family] += 1
            if _is_cjk(char["text"][0]):
                cjk_counter[family] += 1
        body = [c for c in chars if height * 0.06 < c["top"] < height * 0.94]
        if body:
            box = edges.setdefault((round(width), round(height)), {"left": [], "right": [], "top": [], "bottom": []})
            box["left"].append(min(c["x0"] for c in body))
            box["right"].append(width - max(c["x1"] for c in body))
            box["top"].append(min(c["top"] for c in body))
            box["bottom"].append(height - max(c["bottom"] for c in body))
        rows = _group_lines(chars)
        for a, b in zip(rows, rows[1:]):
            delta = b[0]["top"] - a[0]["top"]
            if 0 < delta < 3 * float(a[0].get("size") or 10):
                leadings.append(round(delta * 2) / 2)
        if hasattr(page, "flush_cache"):
            page.flush_cache()
    body_size = size_counter.most_common(1)[0][0] if size_counter else 10.5
    larger = sorted({size for size, count in size_counter.items() if size >= body_size * HEADING_RATIO and count >= 2}, reverse=True)
    margins = {
        key: {side: _clamp(_percentile(values, 0.2, 72.0), 14.0, 144.0) for side, values in box.items()}
        for key, box in edges.items()
    }
    common = Counter(v for v in leadings if body_size * 1.05 <= v <= body_size * 3).most_common(1)
    return {
        "body_size": body_size,
        "heading_sizes": larger[:MAX_HEADING_LEVELS],
        "body_family": family_counter.most_common(1)[0][0] if family_counter else "宋体",
        "cjk_family": cjk_counter.most_common(1)[0][0] if cjk_counter else "宋体",
        "margins": margins,
        "body_leading": common[0][0] if common else None,
    }


def _write_page(writer: DocxWriter, page: PageResult, margins: dict[str, float]) -> None:
    if writer.text_only:
        for item in assemble(page, separate_tabbed_lines=True):
            if isinstance(item, Paragraph):
                writer.add_paragraph(item, 0.0)
            elif isinstance(item, TableItem):
                writer.add_table_text(item)
        return
    writer.start_page(page.width, page.height, margins)
    previous_bottom = None  # 每页第一个元素不加段前距（页面顶部空白由页边距体现）
    previous_column = None
    normal_gap = (float(writer.body_leading) - writer.body_size) if writer.body_leading else writer.body_size * 0.3
    for item in assemble(page):
        column = item.column if isinstance(item, Paragraph) else _column_of(item, page)
        if previous_column is not None and column != previous_column:
            previous_bottom = item.top  # 换栏后纵向位置重新开始
        space = 0.0 if previous_bottom is None else (item.top - previous_bottom - max(0.0, normal_gap)) * 0.9
        left, right = _bounds_for(column, page)
        if isinstance(item, Paragraph):
            writer.add_paragraph(item, space)
        elif isinstance(item, ImageItem):
            writer.add_image(item, space, left, right)
        elif isinstance(item, TableItem):
            writer.add_table(item, space, left)
        previous_bottom = item.bottom
        previous_column = column


def convert(
    source: Path,
    destination: Path,
    password: str | None = None,
    ocr_pages: Callable[[list[int]], Iterable[tuple[int, object, tuple[float, float], list[dict]]]] | None = None,
    check: Callable[..., None] | None = None,
    min_confidence: float = 0.80,
    *,
    mode: str = "layout",
    ocr: str = "auto",
) -> dict[str, object]:
    """PDF → DOCX。返回统计：页数、OCR 页、段落/标题/表格/图片数量。

    mode="text" 写入可编辑正文，ocr="off" 为扫描页写入占位行和 ocrSkippedPages 统计。

    ocr_pages(页号列表) 需按页号顺序逐页产出 (页号, 图像(numpy, 有 shape), (宽pt, 高pt), 识别记录)。
    check(页号, pending_bytes=0) 为资源保护回调（converter.ResourceGuard.check）。
    """
    import pdfplumber
    import pypdfium2 as pdfium

    if mode not in ("layout", "text") or ocr not in ("auto", "off"):
        raise ValueError("PDF 转 Word 的 mode 或 ocr 选项无效。")
    text_only = mode == "text"
    destination.parent.mkdir(parents=True, exist_ok=True)
    pdfium_document = pdfium.PdfDocument(str(source), password=password or None)
    try:
        with pdfplumber.open(str(source), password=password or "") as document:
            profile = _document_profile(document)
            writer = DocxWriter(profile, text_only=text_only)
            page_count = len(document.pages)
            scanned: list[int] = []
            for number, page in enumerate(document.pages, 1):
                # 扫描页 = 几乎没有文字 且 有图片占据较大面积；只有矢量图形的页面按普通页处理（渲染成图形）
                if sum(1 for c in page.chars if c.get("text", "").strip()) < SCANNED_PAGE_MAX_CHARS:
                    area = float(page.width) * float(page.height)
                    image_area = sum(max(0.0, float(i["x1"]) - float(i["x0"])) * max(0.0, float(i["bottom"]) - float(i["top"])) for i in page.images)
                    if image_area >= area * 0.3:
                        scanned.append(number)
                if hasattr(page, "flush_cache"):
                    page.flush_cache()
            ocr_iter: Iterator | None = iter(ocr_pages(scanned)) if ocr == "auto" and scanned and ocr_pages is not None else None
            ocr_done: list[int] = []
            for number, page in enumerate(document.pages, 1):
                if check:
                    check(number)
                width, height = float(page.width), float(page.height)
                margins = profile["margins"].get((round(width), round(height))) or DEFAULT_MARGINS  # type: ignore[union-attr]
                if number in scanned:
                    if ocr_iter is None:
                        writer.start_page(width, height, margins)
                        if ocr == "off":
                            writer.add_skipped_scan(number)
                    else:
                        page_number, image, _, records = next(ocr_iter)
                        shape = getattr(image, "shape", None)
                        image_size = (int(shape[1]), int(shape[0])) if shape is not None else (int(width), int(height))
                        result = ocr_page_result((width, height), image_size, records, min_confidence)
                        ocr_margins = {
                            "left": _clamp(result.column_lefts[0], 14.0, 144.0),
                            "right": _clamp(width - result.column_rights[0], 14.0, 144.0),
                            "top": 36.0, "bottom": 36.0,
                        }
                        result.fill_right = result.column_rights[0]
                        result.column_lefts, result.column_rights = [ocr_margins["left"]], [width - ocr_margins["right"]]
                        _write_page(writer, result, ocr_margins)
                        ocr_done.append(page_number)
                else:
                    pdfium_page = pdfium_document[number - 1]
                    try:
                        pixels_check = (lambda pending, n=number: check(n, pending)) if check else None
                        result = analyze_page(page, pdfium_page, margins, pixels_check, text_only=text_only)
                    finally:
                        pdfium_page.close()
                    _write_page(writer, result, margins)
                if hasattr(page, "flush_cache"):
                    page.flush_cache()
                if hasattr(page, "close"):
                    page.close()
            writer.save(destination)
    finally:
        pdfium_document.close()
    stats: dict[str, object] = dict(writer.stats)
    stats.update({"pages": page_count, "ocrPages": ocr_done})
    if ocr == "off" and scanned:
        stats["ocrSkippedPages"] = scanned
    return stats
