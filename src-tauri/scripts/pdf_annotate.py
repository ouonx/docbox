"""v0.7 P2：写入标准 PDF 注释（pikepdf，MPL-2.0；外观流文字用 reportlab，BSD）。

清单 JSON（前端阅读器标注层生成，坐标为 PDF 用户空间，即 PDF.js convertToPdfPoint 的结果）：
{"author": "作者", "annotations": [
  {"page": 0, "type": "highlight" | "underline" | "strikeout", "quads": [[x1,y1,x2,y2,x3,y3,x4,y4], ...], "color": "#rrggbb", "opacity": 0.4, "contents": ""},
  {"page": 0, "type": "freetext", "rect": [x1,y1,x2,y2], "text": "…", "fontSize": 14, "color": "#…"},
  {"page": 0, "type": "note", "rect": [...], "text": "…", "color": "#…"},（便签不带 Popup，阅读器自行弹出）
  {"page": 0, "type": "ink", "paths": [[x,y,x,y,...], ...], "width": 2, "color": "#…", "opacity": 1},
  {"page": 0, "type": "square", "rect": [...], "width": 2, "color": "#…"},
  {"page": 0, "type": "arrow", "points": [x1,y1,x2,y2], "width": 2, "color": "#…"},
  {"page": 0, "type": "stamp", "rect": [...], "text": "已审核", "color": "#…"},
  {"page": 0, "type": "signature", "rect": [...], "image": "data:image/png;base64,…"}
]}
所有注释都带 /AP /N 外观流、/F 4（打印）、/T 作者、/M 日期、/NM 唯一标识，不拼合进页面内容。
带文字的外观（文本框、印章）嵌入系统中文字体子集；旋转页上的文本框、便签、印章、签名按显示方向保持正立。
"""
from __future__ import annotations

import base64
import json
import math
import uuid
from datetime import datetime
from io import BytesIO
from pathlib import Path

# 系统字体（Windows 自带；只嵌入用到的字形子集，不随安装包分发字体）
SYSTEM_FONTS = {
    "hei": ("黑体", ["simhei.ttf"]),
    "yahei": ("微软雅黑", ["msyh.ttc", "msyh.ttf"]),
    "song": ("宋体", ["simsun.ttc"]),
    "kai": ("楷体", ["simkai.ttf", "STKAITI.TTF"]),
    "fang": ("仿宋", ["simfang.ttf"]),
}
_registered: dict[str, str] = {}


def _fonts_dir() -> Path:
    import os
    return Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"


def register_font(key: str | None) -> str:
    """返回可用于 reportlab 的字体名。系统字体嵌入子集；找不到时回退到内置 STSong-Light（不嵌入）。"""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.ttfonts import TTFont

    key = key or "hei"
    if key in _registered:
        return _registered[key]
    if key == "helvetica":
        _registered[key] = "Helvetica"
        return "Helvetica"
    candidates = [key] + [name for name in ("hei", "yahei", "song") if name != key]
    for candidate in candidates:
        if candidate not in SYSTEM_FONTS:
            continue
        for filename in SYSTEM_FONTS[candidate][1]:
            path = _fonts_dir() / filename
            if not path.is_file():
                continue
            name = f"DocBox-{candidate}"
            try:
                if name not in pdfmetrics.getRegisteredFontNames():
                    pdfmetrics.registerFont(TTFont(name, str(path), subfontIndex=0) if path.suffix.lower() == ".ttc" else TTFont(name, str(path)))
            except Exception:
                continue
            _registered[key] = name
            return name
    try:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    except KeyError:
        pass
    _registered[key] = "STSong-Light"
    return "STSong-Light"


def wrap_text(text: str, font: str, size: float, width: float) -> list[str]:
    """按宽度折行：中文逐字、英文尽量按词。"""
    from reportlab.pdfbase.pdfmetrics import stringWidth

    lines: list[str] = []
    for paragraph in (text or "").replace("\r\n", "\n").split("\n"):
        current = ""
        for char in paragraph:
            trial = current + char
            if current and stringWidth(trial, font, size) > width:
                cut = current.rfind(" ")
                if char != " " and cut > 0 and current[cut + 1:].isascii():
                    lines.append(current[:cut])
                    current = current[cut + 1:] + char
                else:
                    lines.append(current)
                    current = "" if char == " " else char
            else:
                current = trial
        lines.append(current)
    return lines


def _rgb(value: str | None, fallback: tuple[float, float, float] = (0.9, 0.2, 0.15)) -> tuple[float, float, float]:
    try:
        text = (value or "").lstrip("#")
        if len(text) == 3:
            text = "".join(ch * 2 for ch in text)
        return tuple(int(text[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]
    except (ValueError, IndexError):
        return fallback


def _num(value: float) -> str:
    return f"{value:.3f}".rstrip("0").rstrip(".") or "0"


def _pdf_date(now: datetime) -> str:
    offset = now.astimezone().utcoffset()
    minutes = int(offset.total_seconds() // 60) if offset else 0
    sign = "+" if minutes >= 0 else "-"
    return now.strftime("D:%Y%m%d%H%M%S") + f"{sign}{abs(minutes) // 60:02d}'{abs(minutes) % 60:02d}'"


def _norm_rect(rect) -> list[float]:
    x1, y1, x2, y2 = (float(v) for v in rect)
    return [min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)]


def _rotation_matrix(rotation: int, width: float, height: float):
    """外观按“显示方向”绘制（宽 width、高 height）。页面顺时针显示旋转 rotation 时，内容在用户空间逆时针转回。"""
    rotation %= 360
    if rotation == 90:
        return [0, 1, -1, 0, height, 0]
    if rotation == 180:
        return [-1, 0, 0, -1, width, height]
    if rotation == 270:
        return [0, -1, 1, 0, 0, width]
    return [1, 0, 0, 1, 0, 0]


class _Writer:
    def __init__(self, pdf, author: str):
        import pikepdf

        self.pikepdf = pikepdf
        self.pdf = pdf
        self.author = author or "DocBox"
        self.date = _pdf_date(datetime.now())

    def form(self, content: bytes, bbox: list[float], resources=None, matrix=None):
        pk = self.pikepdf
        stream = pk.Stream(self.pdf, content)
        stream["/Type"] = pk.Name.XObject
        stream["/Subtype"] = pk.Name.Form
        stream["/BBox"] = pk.Array([float(v) for v in bbox])
        if matrix:
            stream["/Matrix"] = pk.Array([float(v) for v in matrix])
        stream["/Resources"] = resources if resources is not None else pk.Dictionary()
        return self.pdf.make_indirect(stream)

    def gstate(self, opacity: float, multiply: bool = False):
        pk = self.pikepdf
        state = pk.Dictionary(Type=pk.Name.ExtGState, CA=float(opacity), ca=float(opacity))
        if multiply:
            state["/BM"] = pk.Name.Multiply
        return pk.Dictionary(ExtGState=pk.Dictionary(GS0=state))

    def reportlab_form(self, draw, width: float, height: float, matrix=None):
        """用 reportlab 画一张 width×height 的小页，转成 Form XObject（嵌入字体子集）。"""
        from reportlab.pdfgen.canvas import Canvas

        buffer = BytesIO()
        canvas = Canvas(buffer, pagesize=(max(width, 1), max(height, 1)))
        draw(canvas)
        canvas.showPage()
        canvas.save()
        pk = self.pikepdf
        with pk.open(BytesIO(buffer.getvalue())) as small:
            page = small.pages[0]
            xobject = page.as_form_xobject()
            copied = self.pdf.copy_foreign(xobject)
        copied["/BBox"] = pk.Array([0.0, 0.0, float(max(width, 1)), float(max(height, 1))])
        if matrix:
            copied["/Matrix"] = pk.Array([float(v) for v in matrix])
        return copied

    def base(self, subtype: str, rect: list[float], page_obj, color=None, contents: str = "", flags: int = 4):
        pk = self.pikepdf
        annot = pk.Dictionary(
            Type=pk.Name.Annot,
            Subtype=pk.Name("/" + subtype),
            Rect=pk.Array([float(v) for v in rect]),
            F=flags,
            T=pk.String(self.author),
            M=pk.String(self.date),
            CreationDate=pk.String(self.date),
            NM=pk.String(f"docbox-{uuid.uuid4()}"),
            P=page_obj,
        )
        if color is not None:
            annot["/C"] = pk.Array([float(v) for v in color])
        if contents:
            annot["/Contents"] = pk.String(contents)
        return annot


def _visual_size(rect: list[float], rotation: int) -> tuple[float, float]:
    width, height = rect[2] - rect[0], rect[3] - rect[1]
    return (height, width) if rotation % 180 else (width, height)


def _markup(w: _Writer, item: dict, page_obj):
    quads = [[float(v) for v in quad] for quad in item.get("quads") or [] if len(quad) == 8]
    if not quads:
        raise ValueError("文字标注缺少选区")
    kind = item["type"]
    color = _rgb(item.get("color"), (1.0, 0.85, 0.1) if kind == "highlight" else (0.9, 0.15, 0.15))
    xs = [quad[i] for quad in quads for i in (0, 2, 4, 6)]
    ys = [quad[i] for quad in quads for i in (1, 3, 5, 7)]
    pad = 1.0
    rect = [min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad]
    r, g, b = color
    ops = ["/GS0 gs"]
    if kind == "highlight":
        ops.append(f"{_num(r)} {_num(g)} {_num(b)} rg")
        for q in quads:
            # QuadPoints 顺序：左上、右上、左下、右下（显示方向）
            ops.append(f"{_num(q[0])} {_num(q[1])} m {_num(q[2])} {_num(q[3])} l {_num(q[6])} {_num(q[7])} l {_num(q[4])} {_num(q[5])} l h f")
        opacity = float(item.get("opacity") or 0.4)
        resources = w.gstate(opacity, multiply=True)
    else:
        ops.append(f"{_num(r)} {_num(g)} {_num(b)} RG")
        for q in quads:
            ux, uy, lx, ly = q[0], q[1], q[4], q[5]
            line_height = math.hypot(ux - lx, uy - ly) or 10.0
            ops.append(f"{_num(max(0.6, line_height / 14))} w")
            ratio = 0.08 if kind == "underline" else 0.5  # 下划线贴近底边，删除线在中间
            sx, sy = lx + (ux - lx) * ratio, ly + (uy - ly) * ratio
            ex, ey = q[6] + (q[2] - q[6]) * ratio, q[7] + (q[3] - q[7]) * ratio
            ops.append(f"{_num(sx)} {_num(sy)} m {_num(ex)} {_num(ey)} l S")
        opacity = float(item.get("opacity") or 1.0)
        resources = w.gstate(opacity)
    subtype = {"highlight": "Highlight", "underline": "Underline", "strikeout": "StrikeOut"}[kind]
    annot = w.base(subtype, rect, page_obj, color, item.get("contents") or "")
    annot["/QuadPoints"] = w.pikepdf.Array([v for quad in quads for v in quad])
    annot["/CA"] = opacity
    appearance = w.form("\n".join(ops).encode("ascii"), rect, resources)
    annot["/AP"] = w.pikepdf.Dictionary(N=appearance)
    return [annot]


def _ink(w: _Writer, item: dict, page_obj):
    paths = [[float(v) for v in path] for path in item.get("paths") or [] if len(path) >= 4]
    if not paths:
        raise ValueError("手绘标注没有笔画")
    width = max(0.5, float(item.get("width") or 2))
    color = _rgb(item.get("color"), (0.9, 0.15, 0.15))
    xs = [p[i] for p in paths for i in range(0, len(p), 2)]
    ys = [p[i] for p in paths for i in range(1, len(p), 2)]
    rect = [min(xs) - width, min(ys) - width, max(xs) + width, max(ys) + width]
    ops = ["/GS0 gs", f"{_num(color[0])} {_num(color[1])} {_num(color[2])} RG", f"{_num(width)} w 1 J 1 j"]
    for path in paths:
        ops.append(f"{_num(path[0])} {_num(path[1])} m " + " ".join(f"{_num(path[i])} {_num(path[i + 1])} l" for i in range(2, len(path) - 1, 2)) + " S")
    opacity = float(item.get("opacity") or 1.0)
    annot = w.base("Ink", rect, page_obj, color)
    annot["/InkList"] = w.pikepdf.Array([w.pikepdf.Array(path) for path in paths])
    annot["/BS"] = w.pikepdf.Dictionary(W=width, S=w.pikepdf.Name.S)
    annot["/CA"] = opacity
    annot["/AP"] = w.pikepdf.Dictionary(N=w.form("\n".join(ops).encode("ascii"), rect, w.gstate(opacity)))
    return [annot]


def _square(w: _Writer, item: dict, page_obj):
    rect = _norm_rect(item["rect"])
    width = max(0.5, float(item.get("width") or 2))
    color = _rgb(item.get("color"), (0.9, 0.15, 0.15))
    inset = width / 2
    ops = ["/GS0 gs", f"{_num(color[0])} {_num(color[1])} {_num(color[2])} RG", f"{_num(width)} w",
           f"{_num(rect[0] + inset)} {_num(rect[1] + inset)} {_num(rect[2] - rect[0] - width)} {_num(rect[3] - rect[1] - width)} re S"]
    annot = w.base("Square", rect, page_obj, color)
    annot["/BS"] = w.pikepdf.Dictionary(W=width, S=w.pikepdf.Name.S)
    annot["/AP"] = w.pikepdf.Dictionary(N=w.form("\n".join(ops).encode("ascii"), rect, w.gstate(1.0)))
    return [annot]


def _arrow(w: _Writer, item: dict, page_obj):
    x1, y1, x2, y2 = (float(v) for v in item["points"])
    width = max(0.5, float(item.get("width") or 2))
    color = _rgb(item.get("color"), (0.9, 0.15, 0.15))
    length = math.hypot(x2 - x1, y2 - y1) or 1.0
    head = max(8.0, width * 4)
    ux, uy = (x2 - x1) / length, (y2 - y1) / length
    left = (x2 - head * (ux * math.cos(0.5) - uy * math.sin(0.5)), y2 - head * (uy * math.cos(0.5) + ux * math.sin(0.5)))
    right = (x2 - head * (ux * math.cos(0.5) + uy * math.sin(0.5)), y2 - head * (uy * math.cos(0.5) - ux * math.sin(0.5)))
    xs, ys = [x1, x2, left[0], right[0]], [y1, y2, left[1], right[1]]
    rect = [min(xs) - width, min(ys) - width, max(xs) + width, max(ys) + width]
    ops = ["/GS0 gs", f"{_num(color[0])} {_num(color[1])} {_num(color[2])} RG", f"{_num(width)} w 1 J 1 j",
           f"{_num(x1)} {_num(y1)} m {_num(x2)} {_num(y2)} l S",
           f"{_num(left[0])} {_num(left[1])} m {_num(x2)} {_num(y2)} l {_num(right[0])} {_num(right[1])} l S"]
    pk = w.pikepdf
    annot = w.base("Line", rect, page_obj, color)
    annot["/L"] = pk.Array([x1, y1, x2, y2])
    annot["/LE"] = pk.Array([pk.Name("/None"), pk.Name.OpenArrow])
    annot["/BS"] = pk.Dictionary(W=width, S=pk.Name.S)
    annot["/AP"] = pk.Dictionary(N=w.form("\n".join(ops).encode("ascii"), rect, w.gstate(1.0)))
    return [annot]


def _freetext(w: _Writer, item: dict, page_obj, rotation: int):
    rect = _norm_rect(item["rect"])
    text = str(item.get("text") or "")
    if not text.strip():
        return []
    size = max(6.0, min(72.0, float(item.get("fontSize") or 14)))
    color = _rgb(item.get("color"), (0.1, 0.1, 0.1))
    font = register_font(item.get("font"))
    vw, vh = _visual_size(rect, rotation)
    padding = 2.0

    def draw(canvas):
        canvas.setFillColorRGB(*color)
        canvas.setFont(font, size)
        y = vh - padding - size * 0.88
        for line in wrap_text(text, font, size, vw - padding * 2):
            if y < -size:
                break
            canvas.drawString(padding, y, line)
            y -= size * 1.25

    pk = w.pikepdf
    annot = w.base("FreeText", rect, page_obj, None, text)
    annot["/DA"] = pk.String(f"/Helv {_num(size)} Tf {_num(color[0])} {_num(color[1])} {_num(color[2])} rg")
    annot["/DS"] = pk.String(f"font: {_num(size)}pt sans-serif; color: #{''.join(f'{round(c * 255):02x}' for c in color)}")
    annot["/Q"] = 0
    annot["/BS"] = pk.Dictionary(W=0)
    if rotation % 360:
        annot["/Rotate"] = rotation % 360
    annot["/AP"] = pk.Dictionary(N=w.reportlab_form(draw, vw, vh, _rotation_matrix(rotation, vw, vh)))
    return [annot]


def _stamp_text(w: _Writer, item: dict, page_obj, rotation: int):
    rect = _norm_rect(item["rect"])
    text = str(item.get("text") or "已审核")
    color = _rgb(item.get("color"), (0.82, 0.12, 0.12))
    font = register_font(item.get("font") or "hei")
    vw, vh = _visual_size(rect, rotation)

    def draw(canvas):
        from reportlab.pdfbase.pdfmetrics import stringWidth

        border = max(1.5, vh * 0.06)
        canvas.setStrokeColorRGB(*color)
        canvas.setFillColorRGB(*color)
        canvas.setLineWidth(border)
        canvas.roundRect(border, border, vw - border * 2, vh - border * 2, min(vw, vh) * 0.15, stroke=1, fill=0)
        size = vh * 0.5
        size = min(size, (vw - border * 6) / max(stringWidth(text, font, 1), 0.01))
        canvas.setFont(font, size)
        canvas.drawCentredString(vw / 2, vh / 2 - size * 0.36, text)

    pk = w.pikepdf
    annot = w.base("Stamp", rect, page_obj, color, text)
    annot["/Name"] = pk.Name("/" + "".join(ch for ch in (item.get("name") or "Approved") if ch.isalnum()))
    annot["/AP"] = pk.Dictionary(N=w.reportlab_form(draw, vw, vh, _rotation_matrix(rotation, vw, vh)))
    return [annot]


def _decode_image(data: str):
    from PIL import Image

    raw = data.split(",", 1)[1] if data.startswith("data:") else data
    image = Image.open(BytesIO(base64.b64decode(raw)))
    image.load()
    if max(image.size) > 2400:
        image.thumbnail((2400, 2400))
    return image.convert("RGBA")


def _signature(w: _Writer, item: dict, page_obj, rotation: int):
    import zlib

    rect = _norm_rect(item["rect"])
    image = _decode_image(str(item.get("image") or ""))
    pk = w.pikepdf
    rgb = image.convert("RGB")
    alpha = image.getchannel("A")
    xobject = pk.Stream(w.pdf, zlib.compress(rgb.tobytes(), 6))
    xobject.stream_dict = pk.Dictionary(Type=pk.Name.XObject, Subtype=pk.Name.Image, Width=image.width, Height=image.height,
                                        ColorSpace=pk.Name.DeviceRGB, BitsPerComponent=8, Filter=pk.Name.FlateDecode)
    if alpha.getextrema()[0] < 255:
        mask = pk.Stream(w.pdf, zlib.compress(alpha.tobytes(), 6))
        mask.stream_dict = pk.Dictionary(Type=pk.Name.XObject, Subtype=pk.Name.Image, Width=image.width, Height=image.height,
                                         ColorSpace=pk.Name.DeviceGray, BitsPerComponent=8, Filter=pk.Name.FlateDecode)
        xobject["/SMask"] = w.pdf.make_indirect(mask)
    vw, vh = _visual_size(rect, rotation)
    content = f"q {_num(vw)} 0 0 {_num(vh)} 0 0 cm /Im0 Do Q".encode("ascii")
    resources = pk.Dictionary(XObject=pk.Dictionary(Im0=w.pdf.make_indirect(xobject)))
    annot = w.base("Stamp", rect, page_obj, None, item.get("contents") or "签名")
    annot["/Name"] = pk.Name("/DocBoxSignature")
    annot["/AP"] = pk.Dictionary(N=w.form(content, [0, 0, vw, vh], resources, _rotation_matrix(rotation, vw, vh)))
    return [annot]


def _note(w: _Writer, item: dict, page_obj, rotation: int):
    rect = _norm_rect(item["rect"])
    x, y = rect[0], rect[1]
    rect = [x, y, x + 20, y + 20]
    color = _rgb(item.get("color"), (1.0, 0.82, 0.2))
    r, g, b = color
    # 便签图标：带折角的方块和三条横线（20×20）
    ops = (f"{_num(r)} {_num(g)} {_num(b)} rg 0.35 0.3 0.1 RG 0.8 w\n"
           "1 1 m 19 1 l 19 14 l 14 19 l 1 19 l h B\n"
           "14 19 m 14 14 l 19 14 l S\n"
           "4 11 m 12 11 l S 4 8 m 15 8 l S 4 5 m 15 5 l S")
    pk = w.pikepdf
    annot = w.base("Text", rect, page_obj, color, str(item.get("text") or ""), flags=4 | 8 | 16)
    annot["/Name"] = pk.Name.Comment
    annot["/Open"] = False
    annot["/AP"] = pk.Dictionary(N=w.form(ops.encode("ascii"), [0, 0, 20, 20], None, _rotation_matrix(rotation, 20, 20)))
    return [annot]


def annotate_pdf(spec_path: Path, source: Path, destination: Path, password: str | None) -> dict[str, object]:
    import pikepdf

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    items = spec.get("annotations") or []
    if not items:
        raise ValueError("没有要保存的标注")
    try:
        pdf = pikepdf.open(source, password=password or "", allow_overwriting_input=True)
    except pikepdf.PasswordError:
        raise ValueError("PDF 密码不正确" if password else "PDF 已加密，请输入密码") from None
    counts: dict[str, int] = {}
    with pdf:
        writer = _Writer(pdf, str(spec.get("author") or "DocBox"))
        for item in items:
            index = int(item.get("page", -1))
            if index < 0 or index >= len(pdf.pages):
                raise ValueError(f"标注页码无效：{index + 1}")
            page = pdf.pages[index]
            rotation = int(page.obj.get("/Rotate", 0) or 0) % 360
            kind = item.get("type")
            if kind in {"highlight", "underline", "strikeout"}:
                annots = _markup(writer, item, page.obj)
            elif kind == "ink":
                annots = _ink(writer, item, page.obj)
            elif kind == "square":
                annots = _square(writer, item, page.obj)
            elif kind == "arrow":
                annots = _arrow(writer, item, page.obj)
            elif kind == "freetext":
                annots = _freetext(writer, item, page.obj, rotation)
            elif kind == "stamp":
                annots = _stamp_text(writer, item, page.obj, rotation)
            elif kind == "signature":
                annots = _signature(writer, item, page.obj, rotation)
            elif kind == "note":
                annots = _note(writer, item, page.obj, rotation)
            else:
                raise ValueError(f"不支持的标注类型：{kind}")
            if not annots:
                continue
            if "/Annots" not in page.obj:
                page.obj["/Annots"] = pikepdf.Array()
            for annot in annots:
                page.obj["/Annots"].append(annot if annot.is_indirect else pdf.make_indirect(annot))
            counts[kind] = counts.get(kind, 0) + 1
        destination.parent.mkdir(parents=True, exist_ok=True)
        options: dict[str, object] = {}
        if pdf.is_encrypted and password:
            options["encryption"] = pikepdf.Encryption(owner=password, user=password, R=6)
        pdf.save(destination, **options)
    return {"annotations": sum(counts.values()), "byType": counts}
