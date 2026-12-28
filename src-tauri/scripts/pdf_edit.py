"""v0.7 P3：轻量编辑与元数据。

只用 pikepdf（MPL-2.0）、fontTools（MIT）、pdfminer.six（MIT，仅用其 CMap 解析与编码表）、Pillow。

入口：
- list_fonts()：列出可嵌入的系统字体家族（v0.7.4，结果缓存在 %TEMP% 下的 docbox-fonts-cache.json）。
- inspect_page(source, page, password)：列出一页的文字行、图片与文档元数据，坐标都是 PDF 用户空间。
- apply_edits(spec, source, destination, password)：每次都从原文件开始按顺序重放整份操作清单（撤销 / 预览 = 重放）。

操作清单（JSON）：{"ops": [...]}，每项：
  {"type": "replace-text", "page": 0, "bbox": [x1,y1,x2,y2], "text": "原文", "newText": "新文字", "allowCover": false}
    （无法安全删除原字形时，必须 allowCover=true 才会遮盖覆写，否则报错；界面在用户确认后才传 true）
  {"type": "add-text", "page": 0, "x": 72, "y": 700, "text": "…", "font": "hei|song|yahei|kai|fang|fam:<家族名>", "size": 14, "color": "#rrggbb",
   "bold": false, "italic": false, "underline": false, "strike": false, "letterSpacing": 0, "lineHeight": 1.25, "opacity": 1,
   "align": "left|center|right", "width": 200}
    （x, y 为首行基线起点；v0.7.4 起的样式字段均可省略，省略时输出与旧版一致，此时行距为 1.3 倍）
  replace-text 还可带 "style": {font, size, color, bold, italic, underline, strike, letterSpacing, opacity} 与 "dx"/"dy"（用户空间 pt，整行平移）
  {"type": "add-shape", "page": 0, "shape": "rect|ellipse|line", "rect": [x1,y1,x2,y2], "stroke": "#rrggbb"|null, "fill": "#rrggbb"|null, "width": 1.5, "opacity": 1}
  {"type": "add-image", "page": 0, "rect": [x1,y1,x2,y2], "image": "data:image/png;base64,…"}
  {"type": "image-delete" | "image-move" | "image-replace", "page": 0, "bbox": [...], "newBBox": [...], "image": "data:…"}
  {"type": "metadata", "remove": "all" | ["/Title", ...], "xmp": true}

修改文字：删除内容流中原字形（TJ 中以等宽位移数字代替，后续字形位置不变），再原位写入新文字；
原字体能编码新字符时沿用原字体，否则嵌入相近系统字体子集。文字位于 Form XObject、Type3 字体、
编码无法映射时才退回“遮盖 + 覆写”，并返回 edit-covered 提示（原文仍保留在文件中）。
"""
from __future__ import annotations

import base64
import math
import os
import re
import zlib
from io import BytesIO
from pathlib import Path

import pikepdf
from pikepdf import Array, ContentStreamInlineImage, ContentStreamInstruction, Dictionary, Name, Operator, String

IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
TEXT_SHOW = {"Tj", "TJ", "'", '"'}


# ---------------------------------------------------------------- 矩阵

def mul(m, n):
    a, b, c, d, e, f = m
    A, B, C, D, E, F = n
    return (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F)


def apply(m, x, y):
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


def inverse(m):
    a, b, c, d, e, f = m
    det = a * d - b * c
    if abs(det) < 1e-12:
        raise ValueError("矩阵不可逆")
    ia, ib, ic, id_ = d / det, -b / det, -c / det, a / det
    return (ia, ib, ic, id_, -(e * ia + f * ic), -(e * ib + f * id_))


def bbox_of(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def _f(value) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _num(value: float) -> str:
    text = f"{value:.4f}".rstrip("0").rstrip(".")
    return "0" if text in {"", "-0"} else text


def _iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


# ---------------------------------------------------------------- 字体

def _font_name(font) -> str:
    name = str(font.get("/BaseFont", "")).lstrip("/")
    return re.sub(r"^[A-Z]{6}\+", "", name)


class FontInfo:
    """字节 → 字形（编码、宽度、Unicode）的最小模型，并支持反向编码（沿用原字体写新字）。"""

    def __init__(self, font):
        self.font = font
        self.subtype = str(font.get("/Subtype", ""))
        self.name = _font_name(font)
        self.two_byte = False
        self.editable = True
        self.reason = ""
        self.widths: dict[int, float] = {}
        self.default_width = 0.0
        self.unicode: dict[int, str] = {}
        self.font_matrix_scale = 1.0
        descriptor = None
        if self.subtype == "/Type0":
            encoding = font.get("/Encoding")
            if not isinstance(encoding, Name) or str(encoding) not in {"/Identity-H"}:
                self.editable = False
                self.reason = "竖排或非 Identity 编码的字体" if str(encoding) == "/Identity-V" else "字体编码无法映射"
            self.two_byte = True
            descendants = font.get("/DescendantFonts")
            cid = descendants[0] if descendants is not None and len(descendants) else Dictionary()
            descriptor = cid.get("/FontDescriptor")
            self.default_width = _f(cid.get("/DW", 1000))
            widths = cid.get("/W")
            if widths is not None:
                items = list(widths)
                index = 0
                while index < len(items):
                    first = int(items[index])
                    second = items[index + 1] if index + 1 < len(items) else None
                    if isinstance(second, Array):
                        for offset, width in enumerate(second):
                            self.widths[first + offset] = _f(width)
                        index += 2
                    else:
                        last = int(second) if second is not None else first
                        width = _f(items[index + 2]) if index + 2 < len(items) else self.default_width
                        for code in range(first, last + 1):
                            self.widths[code] = width
                        index += 3
        else:
            if self.subtype == "/Type3":
                self.editable = False
                self.reason = "Type3 字体"
                matrix = font.get("/FontMatrix")
                if matrix is not None:
                    self.font_matrix_scale = _f(matrix[0]) * 1000
            descriptor = font.get("/FontDescriptor")
            first = int(font.get("/FirstChar", 0))
            widths = font.get("/Widths")
            if widths is not None:
                for offset, width in enumerate(widths):
                    self.widths[first + offset] = _f(width) * self.font_matrix_scale
            self.default_width = _f(descriptor.get("/MissingWidth", 0)) if descriptor is not None else 0.0
            self._simple_encoding(widths is None)
        self.ascent, self.descent = 0.88, -0.12
        if descriptor is not None:
            ascent = _f(descriptor.get("/Ascent", 0)) / 1000
            descent = _f(descriptor.get("/Descent", 0)) / 1000
            if 0.3 < ascent < 1.5:
                self.ascent = ascent
            if -0.6 < descent < 0:
                self.descent = descent
        self.bold = "bold" in self.name.lower() or (descriptor is not None and _f(descriptor.get("/StemV", 0)) > 120)
        # v0.7.4：更完整的粗体 / 斜体猜测（只用于 inspect 与样式修改；self.bold 保持旧逻辑，旧的回退字体选择不变）
        lower = self.name.lower()
        flags = int(_f(descriptor.get("/Flags", 0))) if descriptor is not None else 0
        weight = _f(descriptor.get("/FontWeight", 0)) if descriptor is not None else 0
        self.style_bold = self.bold or bool(re.search(r"black|heavy|semibold|demibold|extrabold|ultrabold|demi\b|[-,]bd\b|bd$|-b$|,b$", lower)) \
            or bool(flags & (1 << 18)) or weight >= 600
        italic_angle = _f(descriptor.get("/ItalicAngle", 0)) if descriptor is not None else 0
        self.italic = bool(re.search(r"italic|oblique|kursiv|[-,]it\b|[-,](bold)?i$|-bi\b|,bolditalic", lower)) or bool(flags & 64) or abs(italic_angle) > 0.5
        to_unicode = font.get("/ToUnicode")
        if isinstance(to_unicode, pikepdf.Stream):
            try:
                from pdfminer.cmapdb import CMapParser, FileUnicodeMap
                cmap = FileUnicodeMap()
                CMapParser(cmap, BytesIO(to_unicode.read_bytes())).run()
                self.unicode.update({int(k): v for k, v in cmap.cid2unichr.items() if isinstance(v, str)})
            except Exception:
                pass
        if self.editable and not self.unicode:
            self.editable = False
            self.reason = "字体缺少文字映射"
        self.reverse: dict[str, int] = {}
        for code, text in self.unicode.items():
            if len(text) == 1 and text not in self.reverse and (code in self.widths or self.default_width > 0):
                self.reverse[text] = code

    def _simple_encoding(self, need_std_widths: bool):
        from pdfminer import encodingdb, latin_enc
        from pdfminer.encodingdb import name2unicode

        encoding = self.font.get("/Encoding")
        base = "StandardEncoding"
        differences = None
        if isinstance(encoding, Name):
            base = str(encoding).lstrip("/")
        elif isinstance(encoding, Dictionary):
            if "/BaseEncoding" in encoding:
                base = str(encoding["/BaseEncoding"]).lstrip("/")
            differences = encoding.get("/Differences")
        column = {"StandardEncoding": 1, "MacRomanEncoding": 2, "WinAnsiEncoding": 3, "PDFDocEncoding": 4}.get(base, 1)
        names: dict[int, str] = {}
        for entry in latin_enc.ENCODING:
            code = entry[column]
            if code is not None:
                names[code] = entry[0]
        if differences is not None:
            code = 0
            for item in differences:
                if isinstance(item, Name):
                    names[code] = str(item).lstrip("/")
                    code += 1
                else:
                    code = int(item)
        for code, glyph in names.items():
            try:
                self.unicode[code] = name2unicode(glyph)
            except Exception:
                continue
        if need_std_widths:
            from pdfminer.fontmetrics import FONT_METRICS
            metrics = FONT_METRICS.get(self.name)
            if metrics:
                glyph_widths = metrics[1]  # pdfminer 以 Unicode 字符为键
                for code in names:
                    char = self.unicode.get(code)
                    if char in glyph_widths:
                        self.widths[code] = float(glyph_widths[char])

    def codes(self, data: bytes) -> list[tuple[bytes, int]]:
        if self.two_byte:
            return [(data[i:i + 2], int.from_bytes(data[i:i + 2].ljust(2, b"\0"), "big")) for i in range(0, len(data), 2)]
        return [(data[i:i + 1], data[i]) for i in range(len(data))]

    def width(self, code: int) -> float:
        return self.widths.get(code, self.default_width) / 1000

    def encode(self, text: str) -> list[int] | None:
        out = []
        for char in text:
            code = self.reverse.get(char)
            if code is None:
                return None
            out.append(code)
        return out

    def code_bytes(self, code: int) -> bytes:
        return code.to_bytes(2, "big") if self.two_byte else bytes([code])


# ---------------------------------------------------------------- 内容流解释

class Glyph:
    __slots__ = ("op", "slot", "code", "char", "origin", "advance", "bbox", "font", "font_key", "size", "state", "trm_lin", "in_form", "matrix")


class TextState:
    def __init__(self):
        self.tc = 0.0
        self.tw = 0.0
        self.th = 1.0
        self.tl = 0.0
        self.font = None
        self.font_key = None
        self.size = 0.0
        self.rise = 0.0
        self.mode = 0

    def copy(self):
        other = TextState()
        other.__dict__.update(self.__dict__)
        return other


class GState:
    def __init__(self):
        self.ctm = IDENTITY
        self.text = TextState()
        self.fill = [("g", [0])]  # 重放填充颜色用的操作序列

    def copy(self):
        other = GState()
        other.ctm = self.ctm
        other.text = self.text.copy()
        other.fill = list(self.fill)
        return other


class PageScan:
    """解析一页：glyphs（含 Form 内）与 images。op 索引只对顶层内容流有效。"""

    def __init__(self, pdf, page):
        self.pdf = pdf
        self.page = page
        self.instructions = list(pikepdf.parse_content_stream(page))
        self.glyphs: list[Glyph] = []
        self.images: list[dict] = []
        self.fonts: dict[int, FontInfo] = {}
        self._walk(self.instructions, page.obj.get("/Resources", Dictionary()), IDENTITY, None, 0)

    def font_info(self, font) -> FontInfo:
        key = font.objgen if font.is_indirect else id(font)
        if key not in self.fonts:
            self.fonts[key] = FontInfo(font)
        return self.fonts[key]

    def _walk(self, instructions, resources, base_ctm, form_op, depth):
        gs = GState()
        gs.ctm = base_ctm
        stack: list[GState] = []
        tm = tlm = IDENTITY
        fonts = resources.get("/Font", Dictionary()) if resources is not None else Dictionary()
        xobjects = resources.get("/XObject", Dictionary()) if resources is not None else Dictionary()
        for index, item in enumerate(instructions):
            top_index = index if form_op is None else form_op
            if isinstance(item, ContentStreamInlineImage):
                image = item.iimage
                self._add_image(top_index, form_op is not None, gs.ctm, None, "inline", int(image.width), int(image.height))
                continue
            op = str(item.operator)
            args = list(item.operands)
            if op == "q":
                stack.append(gs.copy())
            elif op == "Q":
                if stack:
                    gs = stack.pop()
            elif op == "cm" and len(args) == 6:
                gs.ctm = mul(tuple(_f(v) for v in args), gs.ctm)
            elif op in {"g", "rg", "k"}:
                gs.fill = [(op, args)]
            elif op == "cs":
                gs.fill = [("cs", args)]
            elif op in {"sc", "scn"}:
                gs.fill = [entry for entry in gs.fill if entry[0] == "cs"] + [(op, args)]
            elif op == "BT":
                tm = tlm = IDENTITY
            elif op == "Tc" and args:
                gs.text.tc = _f(args[0])
            elif op == "Tw" and args:
                gs.text.tw = _f(args[0])
            elif op == "Tz" and args:
                gs.text.th = _f(args[0]) / 100
            elif op == "TL" and args:
                gs.text.tl = _f(args[0])
            elif op == "Ts" and args:
                gs.text.rise = _f(args[0])
            elif op == "Tr" and args:
                gs.text.mode = int(_f(args[0]))
            elif op == "Tf" and len(args) == 2:
                font = fonts.get(args[0]) if fonts is not None else None
                gs.text.font = self.font_info(font) if isinstance(font, Dictionary) else None
                gs.text.font_key = str(args[0])
                gs.text.size = _f(args[1])
            elif op == "Td" and len(args) == 2:
                tlm = mul((1, 0, 0, 1, _f(args[0]), _f(args[1])), tlm)
                tm = tlm
            elif op == "TD" and len(args) == 2:
                gs.text.tl = -_f(args[1])
                tlm = mul((1, 0, 0, 1, _f(args[0]), _f(args[1])), tlm)
                tm = tlm
            elif op == "Tm" and len(args) == 6:
                tlm = tm = tuple(_f(v) for v in args)
            elif op == "T*":
                tlm = mul((1, 0, 0, 1, 0, -gs.text.tl), tlm)
                tm = tlm
            elif op in TEXT_SHOW:
                if op in {"'", '"'}:
                    if op == '"' and len(args) == 3:
                        gs.text.tw, gs.text.tc = _f(args[0]), _f(args[1])
                    tlm = mul((1, 0, 0, 1, 0, -gs.text.tl), tlm)
                    tm = tlm
                tm = self._show(index, top_index, form_op is not None, args, gs, tm)
            elif op == "Do" and args and depth < 6:
                xobject = xobjects.get(args[0]) if xobjects is not None else None
                if not isinstance(xobject, pikepdf.Stream):
                    continue
                subtype = str(xobject.get("/Subtype", ""))
                if subtype == "/Image":
                    self._add_image(top_index, form_op is not None, gs.ctm, str(args[0]), "xobject", int(xobject.get("/Width", 0)), int(xobject.get("/Height", 0)))
                elif subtype == "/Form":
                    matrix = tuple(_f(v) for v in xobject.get("/Matrix", Array([1, 0, 0, 1, 0, 0])))
                    try:
                        inner = list(pikepdf.parse_content_stream(xobject))
                    except Exception:
                        continue
                    before = len(self.images)
                    glyphs_before = len(self.glyphs)
                    self._walk(inner, xobject.get("/Resources", resources), mul(matrix, gs.ctm), top_index, depth + 1)
                    # 只画一张图、没有文字的顶层 Form：整个 Do 可以安全地移动、删除、替换
                    new_images = self.images[before:]
                    if form_op is None and len(new_images) == 1 and len(self.glyphs) == glyphs_before:
                        new_images[0]["topLevel"] = True
                        new_images[0]["outerCtm"] = gs.ctm

    def _add_image(self, op_index, in_form, ctm, name, kind, width, height):
        corners = [apply(ctm, x, y) for x, y in ((0, 0), (1, 0), (1, 1), (0, 1))]
        self.images.append({"op": op_index, "topLevel": not in_form, "ctm": ctm, "outerCtm": ctm, "name": name, "kind": kind, "pixels": [width, height], "bbox": bbox_of(corners)})

    def _show(self, op_index, top_index, in_form, args, gs, tm):
        state = gs.text
        font = state.font
        if font is None or state.size == 0:
            return tm
        operands = args[-1] if args else None
        items = list(operands) if isinstance(operands, Array) else [operands]
        slot = 0
        for item in items:
            if isinstance(item, String):
                for raw, code in font.codes(bytes(item)):
                    w0 = font.width(code)
                    space = (state.tw if (not font.two_byte and code == 32) else 0.0)
                    tx = (w0 * state.size + state.tc + space) * state.th
                    trm_base = mul((state.size * state.th, 0, 0, state.size, 0, state.rise), mul(tm, gs.ctm))
                    corners = [apply(trm_base, x, y) for x, y in ((0, font.descent), (w0, font.descent), (w0, font.ascent), (0, font.ascent))]
                    glyph = Glyph()
                    glyph.op = top_index
                    glyph.slot = slot
                    glyph.code = code
                    glyph.char = font.unicode.get(code, "")
                    text_matrix = mul(tm, gs.ctm)
                    glyph.matrix = text_matrix
                    glyph.origin = apply(text_matrix, 0, 0)
                    scale_x = math.hypot(text_matrix[0], text_matrix[1])
                    glyph.advance = tx * scale_x
                    glyph.bbox = bbox_of(corners)
                    glyph.font = font
                    glyph.font_key = state.font_key
                    glyph.size = state.size
                    glyph.state = (gs.copy(), state.copy())
                    glyph.trm_lin = text_matrix[:4]
                    glyph.in_form = in_form
                    self.glyphs.append(glyph)
                    tm = mul((1, 0, 0, 1, tx, 0), tm)
                    slot += 1
            elif item is not None:
                try:
                    number = _f(item)
                except Exception:
                    number = 0.0
                tm = mul((1, 0, 0, 1, -number / 1000 * state.size * state.th, 0), tm)
        return tm


# ---------------------------------------------------------------- 文字行

class Line:
    def __init__(self, glyphs: list[Glyph]):
        first = glyphs[0]
        a, b = first.trm_lin[0], first.trm_lin[1]
        norm = math.hypot(a, b) or 1.0
        self.dir = (a / norm, b / norm)
        self.normal = (-self.dir[1], self.dir[0])
        self.origin = first.origin
        self.glyphs = sorted(glyphs, key=lambda g: self.u(g.origin))
        size = abs(first.size) * math.hypot(first.trm_lin[2], first.trm_lin[3])
        self.size = size
        # 字符序列：字形或字间空隙形成的虚拟空格
        self.chars: list[dict] = []
        previous_end = None
        for glyph in self.glyphs:
            start = self.u(glyph.origin)
            if previous_end is not None and start - previous_end > 0.28 * size:
                self.chars.append({"char": " ", "glyph": None, "u0": previous_end, "u1": start})
            self.chars.append({"char": glyph.char or "\ufffd", "glyph": glyph, "u0": start, "u1": start + glyph.advance})
            previous_end = start + glyph.advance
        self.text = "".join(item["char"] for item in self.chars)
        self.bbox = bbox_of([p for g in self.glyphs for p in ((g.bbox[0], g.bbox[1]), (g.bbox[2], g.bbox[3]))])
        reasons = [g.font.reason for g in self.glyphs if not g.font.editable]
        if any(g.in_form for g in self.glyphs):
            reasons.insert(0, "文字位于表单对象（Form XObject）中")
        if any(not g.char for g in self.glyphs):
            reasons.append("部分字形无法识别为文字")
        self.reason = reasons[0] if reasons else ""
        self.editable = not reasons

    def u(self, point) -> float:
        return (point[0] - self.origin[0]) * self.dir[0] + (point[1] - self.origin[1]) * self.dir[1]

    def point(self, u: float):
        return (self.origin[0] + self.dir[0] * u, self.origin[1] + self.dir[1] * u)

    def style(self) -> dict:
        """原行的粗体 / 斜体：字体本身（名称、Flags、StemV）或伪粗体（Tr 2）/ 伪斜体（文字矩阵斜切）。"""
        first = self.glyphs[0]
        mode = first.state[1].mode
        a, b, c, d = first.trm_lin
        nu, nv = math.hypot(a, b) or 1.0, math.hypot(c, d) or 1.0
        skew = abs((a * c + b * d) / (nu * nv)) > 0.1
        return {"fontBold": first.font.style_bold, "fakeBold": mode in (1, 2, 5, 6), "fontItalic": first.font.italic, "skew": skew,
                "bold": first.font.style_bold or mode in (1, 2, 5, 6), "italic": first.font.italic or skew}

    def to_json(self, index: int) -> dict:
        first = self.glyphs[0]
        fill = first.state[0].fill
        style = self.style()
        ts = first.state[1]
        scale_x = math.hypot(first.trm_lin[0], first.trm_lin[1])
        font_key = similar_font_key(first.font.name, first.font.bold, self.text)
        return {
            "id": index, "text": self.text, "bbox": [round(v, 2) for v in self.bbox], "size": round(self.size, 2),
            "font": first.font.name, "color": _fill_hex(fill), "editable": self.editable, "reason": self.reason,
            "angle": round(math.degrees(math.atan2(self.dir[1], self.dir[0])), 1),
            "bold": style["bold"], "italic": style["italic"], "fontKey": font_key,
            "fontFamily": guess_font_family(first.font.name, font_key), "letterSpacing": round(ts.tc * ts.th * scale_x, 3),
        }


def group_lines(glyphs: list[Glyph]) -> list[Line]:
    buckets: dict[tuple, list[Glyph]] = {}
    for glyph in glyphs:
        a, b = glyph.trm_lin[0], glyph.trm_lin[1]
        norm = math.hypot(a, b) or 1.0
        direction = (round(a / norm, 2), round(b / norm, 2))
        normal = (-b / norm, a / norm)
        size = abs(glyph.size) * math.hypot(glyph.trm_lin[2], glyph.trm_lin[3]) or 1.0
        offset = glyph.origin[0] * normal[0] + glyph.origin[1] * normal[1]
        key = (direction, round(offset / max(0.5, size * 0.2)))
        buckets.setdefault(key, []).append(glyph)
    lines: list[Line] = []
    for members in buckets.values():
        line = Line(members)
        # 同一基线上间距过大（如多栏）时拆开
        current: list[Glyph] = []
        previous_end = None
        for glyph in line.glyphs:
            start = line.u(glyph.origin)
            if current and previous_end is not None and (start - previous_end > 2.5 * line.size or start < previous_end - 0.6 * line.size):
                lines.append(Line(current))
                current = []
            current.append(glyph)
            previous_end = start + glyph.advance
        if current:
            lines.append(Line(current))
    lines.sort(key=lambda item: (-round(item.bbox[3] / 4), item.bbox[0]))
    return lines


def _fill_hex(fill) -> str:
    for op, args in reversed(fill):
        values = [_f(v) for v in args]
        if op == "g" and values:
            return "#" + f"{round(values[0] * 255):02x}" * 3
        if op == "rg" and len(values) == 3:
            return "#" + "".join(f"{round(v * 255):02x}" for v in values)
        if op == "k" and len(values) == 4:
            c, m, y, k = values
            return "#" + "".join(f"{round(255 * (1 - v) * (1 - k)):02x}" for v in (c, m, y))
    return "#000000"


def _hex_rgb(value: str | None):
    text = (value or "#000000").lstrip("#")
    if len(text) != 6:
        return (0.0, 0.0, 0.0)
    return tuple(int(text[i:i + 2], 16) / 255 for i in (0, 2, 4))


# ---------------------------------------------------------------- 系统字体子集（Type0 Identity-H）

SYSTEM_FONTS = {
    "hei": ["simhei.ttf"],
    "yahei": ["msyh.ttc", "msyh.ttf"],
    "yahei-bold": ["msyhbd.ttc", "msyh.ttc"],
    "song": ["simsun.ttc"],
    "kai": ["simkai.ttf"],
    "fang": ["simfang.ttf"],
    "times": ["times.ttf"],
    "times-bold": ["timesbd.ttf", "times.ttf"],
    "arial": ["arial.ttf"],
    "arial-bold": ["arialbd.ttf", "arial.ttf"],
    "courier": ["cour.ttf"],
}
FONT_LABELS = {"hei": "黑体", "yahei": "微软雅黑", "yahei-bold": "微软雅黑粗体", "song": "宋体", "kai": "楷体", "fang": "仿宋",
               "times": "Times New Roman", "times-bold": "Times New Roman 粗体", "arial": "Arial", "arial-bold": "Arial 粗体", "courier": "Courier New"}


def similar_font_key(name: str, bold: bool, text: str) -> str:
    lower = name.lower()
    cjk = any(ord(ch) > 0x2E7F for ch in text)
    if "fang" in lower:
        return "fang"
    if "kai" in lower:
        return "kai"
    serif = any(key in lower for key in ("song", "sun", "ming", "serif", "times", "roman", "georgia", "garamond", "batang"))
    mono = any(key in lower for key in ("courier", "mono", "consol"))
    if cjk:
        if serif and "sans" not in lower:
            return "song"
        if "hei" in lower and "yahei" not in lower:
            return "hei"
        return "yahei-bold" if bold else "yahei"
    if mono:
        return "courier"
    if serif and "sans" not in lower:
        return "times-bold" if bold else "times"
    return "arial-bold" if bold else "arial"


# 旧字体键对应的系统字体家族（name id 1 英文名），用于给旧键找真粗体 / 真斜体字面
LEGACY_FAMILY = {"hei": "SimHei", "song": "SimSun", "yahei": "Microsoft YaHei", "kai": "KaiTi", "fang": "FangSong",
                 "times": "Times New Roman", "arial": "Arial", "courier": "Courier New"}


def _legacy_base(key: str) -> tuple[str, bool]:
    """'yahei-bold' → ('yahei', True)。"""
    if key.endswith("-bold"):
        return key[:-5], True
    return key, False


# ---------------------------------------------------------------- 系统字体目录（v0.7.4）
#
# 直接解析 sfnt 表目录与 name / OS/2 / cmap 表头（不用 fontTools 全量解析），冷启动扫描几百个字体也很快。
# 家族按 name id 1（传统 RIBBI 家族名）分组：正好对应 常规 / 粗体 / 斜体 / 粗斜体 四种字面。

FONT_CACHE_VERSION = 1
FONT_EXTENSIONS = {".ttf", ".otf", ".ttc"}
# 图标 / 符号字体：没法拿来写文字
_ICON_FONT_WORDS = ("emoji", "symbol", "assets", "icons", "wingding", "webdings", "marlett", "mt extra", "holomdl2", "bssym", "refspecialty")


def _font_dirs() -> list[tuple[str, Path]]:
    dirs = [("sys", Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts")]
    local = os.environ.get("LOCALAPPDATA")
    if local:
        dirs.append(("user", Path(local) / "Microsoft" / "Windows" / "Fonts"))
    return dirs


def _font_listing() -> tuple[list[tuple[str, Path]], str]:
    import hashlib

    files: list[tuple[str, Path]] = []
    digest = hashlib.sha1(f"v{FONT_CACHE_VERSION}".encode())
    for tag, folder in _font_dirs():
        try:
            entries = sorted(os.scandir(folder), key=lambda entry: entry.name.lower())
        except OSError:
            continue
        for entry in entries:
            if os.path.splitext(entry.name)[1].lower() not in FONT_EXTENSIONS:
                continue
            try:
                stat = entry.stat()
            except OSError:
                continue
            files.append((tag, Path(entry.path)))
            digest.update(f"{tag}|{entry.name}|{stat.st_size}|{stat.st_mtime_ns}\n".encode("utf-8", "replace"))
    return files, digest.hexdigest()


def _sfnt_tables(handle, offset: int) -> dict[bytes, tuple[int, int]]:
    import struct

    handle.seek(offset)
    header = handle.read(12)
    if len(header) < 12:
        return {}
    count = struct.unpack(">H", header[4:6])[0]
    raw = handle.read(16 * count)
    tables = {}
    for index in range(min(count, len(raw) // 16)):
        tag, _, table_offset, length = struct.unpack(">4sIII", raw[16 * index:16 * index + 16])
        tables[tag] = (table_offset, length)
    return tables


def _sfnt_face(handle, offset: int) -> dict | None:
    import struct

    tables = _sfnt_tables(handle, offset)
    if b"name" not in tables or b"cmap" not in tables:
        return None
    face: dict = {"outline": "glyf" if b"glyf" in tables else ("cff" if (b"CFF " in tables or b"CFF2" in tables) else None),
                  "variable": b"fvar" in tables}
    # cmap：只看子表平台，必须有 Unicode 子表（排除只有 3,0 的符号字体）
    cmap_offset, _ = tables[b"cmap"]
    handle.seek(cmap_offset)
    head = handle.read(4)
    if len(head) < 4:
        return None
    count = struct.unpack(">H", head[2:4])[0]
    records = handle.read(8 * count)
    platforms = {struct.unpack(">HH", records[8 * i:8 * i + 4]) for i in range(len(records) // 8)}
    face["unicode"] = any(p == 0 or (p == 3 and e in (1, 10)) for p, e in platforms)
    # OS/2
    face.update(weight=400, fsType=0, fsSelection=0, cjk=False, latin=True)
    if b"OS/2" in tables:
        os2_offset, os2_length = tables[b"OS/2"]
        handle.seek(os2_offset)
        os2 = handle.read(min(os2_length, 86))
        if len(os2) >= 64:
            face["weight"] = struct.unpack(">H", os2[4:6])[0]
            face["fsType"] = struct.unpack(">H", os2[8:10])[0]
            ranges = struct.unpack(">IIII", os2[42:58])
            face["fsSelection"] = struct.unpack(">H", os2[62:64])[0]
            code_pages = struct.unpack(">I", os2[78:82])[0] if len(os2) >= 82 and struct.unpack(">H", os2[0:2])[0] >= 1 else 0
            # 汉字：CJK 统一表意文字（ulUnicodeRange bit 59）或 简中 / 繁中代码页（bit 18 / 20）
            face["cjk"] = bool(ranges[1] & (1 << (59 - 32))) or bool(code_pages & ((1 << 18) | (1 << 20)))
            face["latin"] = bool(ranges[0] & 1)
    # name：只取 1 / 2 / 6 / 16
    name_offset, name_length = tables[b"name"]
    handle.seek(name_offset)
    data = handle.read(name_length)
    if len(data) < 6:
        return None
    _, count, string_offset = struct.unpack(">HHH", data[:6])
    names: dict[tuple[int, int], str] = {}
    mac_names: dict[int, str] = {}
    for index in range(count):
        record = data[6 + 12 * index:18 + 12 * index]
        if len(record) < 12:
            break
        platform, encoding, language, name_id, length, offset_ = struct.unpack(">HHHHHH", record)
        if name_id not in (1, 2, 6, 16):
            continue
        raw = data[string_offset + offset_:string_offset + offset_ + length]
        if platform == 3 and encoding in (0, 1, 10):
            try:
                names.setdefault((name_id, language), raw.decode("utf-16-be").strip("\x00 "))
            except UnicodeDecodeError:
                continue
        elif platform == 1 and encoding == 0 and language == 0:
            mac_names.setdefault(name_id, raw.decode("mac-roman", "replace").strip("\x00 "))

    def pick(name_id: int, languages) -> str:
        for language in languages:
            value = names.get((name_id, language))
            if value:
                return value
        return ""

    english = (0x409, 0x809, 0xC09, 0x1009)
    face["family"] = pick(1, english) or next((v for (n, _), v in names.items() if n == 1 and v), "") or mac_names.get(1, "")
    face["familyZh"] = pick(1, (0x804,)) or pick(1, (0x404, 0xC04, 0x1004, 0x1404))
    face["subfamily"] = pick(2, english) or mac_names.get(2, "")
    face["psName"] = pick(6, english) or mac_names.get(6, "")
    return face


def _scan_font_file(path: Path) -> list[dict]:
    import struct

    faces = []
    with open(path, "rb") as handle:
        tag = handle.read(4)
        if tag == b"ttcf":
            handle.read(4)
            count = struct.unpack(">I", handle.read(4))[0]
            offsets = struct.unpack(f">{count}I", handle.read(4 * count))
        else:
            offsets = (0,)
        for index, offset in enumerate(offsets):
            try:
                face = _sfnt_face(handle, offset)
            except (struct.error, OSError, ValueError):
                face = None
            if face is not None:
                face["index"] = index
                faces.append(face)
    return faces


def _face_usable(face: dict) -> bool:
    family = face.get("family") or ""
    if not family or family.startswith(".") or not face.get("unicode"):
        return False
    # 0x0002 受限许可嵌入；0x0200 只允许嵌入位图；0x0100 不允许子集化（我们总是嵌入子集）
    if face.get("fsType", 0) & 0x0302:
        return False
    # 只支持 TrueType 轮廓（EmbeddedFont 以 FontFile2 嵌入）：排除 CFF 的 .otf 与纯位图字体
    if face.get("outline") != "glyf":
        return False
    lower = family.lower()
    if any(word in lower for word in _ICON_FONT_WORDS):
        return False
    return bool(face.get("latin") or face.get("cjk"))


def _style_slot(bold: bool, italic: bool) -> str:
    return "boldItalic" if bold and italic else "bold" if bold else "italic" if italic else "regular"


def scan_fonts() -> dict:
    files, digest = _font_listing()
    faces: dict[str, dict] = {}
    families: dict[str, dict] = {}
    for tag, path in files:
        try:
            found = _scan_font_file(path)
        except OSError:
            continue
        for face in found:
            if not _face_usable(face):
                continue
            face_id = f"{tag}:{path.name}#{face['index']}"
            selection = face.get("fsSelection", 0)
            sub = (face.get("subfamily") or "").lower()
            bold = bool(selection & 0x20) or "bold" in sub
            italic = bool(selection & 0x201) or "italic" in sub or "oblique" in sub
            faces[face_id] = {"path": str(path), "index": face["index"], "family": face["family"], "bold": bold, "italic": italic,
                              "weight": face.get("weight", 400), "psName": face.get("psName", ""), "variable": face.get("variable", False)}
            family_key = face["family"].lower()
            family = families.setdefault(family_key, {"key": f"fam:{face['family']}", "label": face.get("familyZh") or face["family"],
                                                      "cjk": False, "slots": {}})
            if face.get("familyZh") and family["label"] == face["family"]:
                family["label"] = face["familyZh"]
            family["cjk"] = family["cjk"] or bool(face.get("cjk"))
            slot = _style_slot(bold, italic)
            # 同一字面有多个候选（如 Light / Semibold 也标了常规）：取字重最接近 400 / 700 的
            score = abs(face.get("weight", 400) - (700 if bold else 400))
            current = family["slots"].get(slot)
            if current is None or score < current[0]:
                family["slots"][slot] = (score, face_id)
    result = []
    for family in families.values():
        slots = {slot: value[1] for slot, value in family["slots"].items()}
        ordered = {slot: slots[slot] for slot in ("regular", "bold", "italic", "boldItalic") if slot in slots}
        result.append({"key": family["key"], "label": family["label"], "cjk": family["cjk"], "faces": ordered})

    def sort_key(item):
        label = item["label"]
        has_zh = any(ord(ch) > 0x2E7F for ch in label)
        # GBK 编码顺序中一级汉字按拼音排列，正好给中文名一个自然的顺序
        return (not item["cjk"], not has_zh, label.encode("gbk", "replace") if has_zh else label.lower().encode("utf-8"))

    result.sort(key=sort_key)
    return {"version": FONT_CACHE_VERSION, "digest": digest, "families": result, "faces": faces}


def _font_cache_path() -> Path:
    import tempfile

    return Path(os.environ.get("TEMP") or tempfile.gettempdir()) / "docbox-fonts-cache.json"


_CATALOG: dict | None = None


def font_catalog() -> dict:
    """读取字体目录：缓存有效（两个字体目录的文件名 + 大小 + mtime 摘要一致）就直接用，否则重新扫描并写缓存。"""
    import json

    global _CATALOG
    if _CATALOG is not None:
        return _CATALOG
    _, digest = _font_listing()
    cache = _font_cache_path()
    try:
        cached = json.loads(cache.read_text(encoding="utf-8"))
        if cached.get("version") == FONT_CACHE_VERSION and cached.get("digest") == digest and isinstance(cached.get("families"), list):
            cached["cached"] = True
            _CATALOG = cached
            return cached
    except (OSError, ValueError):
        pass
    catalog = scan_fonts()
    try:
        temp = cache.with_name(f"{cache.name}.{os.getpid()}.tmp")
        temp.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
        os.replace(temp, cache)
    except OSError:
        pass
    catalog["cached"] = False
    _CATALOG = catalog
    return catalog


def list_fonts() -> dict:
    import time

    started = time.perf_counter()
    catalog = font_catalog()
    return {"families": catalog["families"], "cached": bool(catalog.get("cached")), "elapsedMs": round((time.perf_counter() - started) * 1000)}


class FontChoice:
    """一次写字要用的字体字面：系统字体文件 + 需要补的假粗体 / 假斜体。"""

    def __init__(self, cache_key: str, label: str, path: Path | None = None, index: int = 0, legacy: str | None = None,
                 fake_bold: bool = False, fake_italic: bool = False):
        self.cache_key = cache_key
        self.label = label
        self.path = path
        self.index = index
        self.legacy = legacy
        self.fake_bold = fake_bold
        self.fake_italic = fake_italic


def _choose_face(family: dict, faces: dict, bold: bool, italic: bool):
    """家族里选最接近的字面，返回 (face_id, 需要假粗体, 需要假斜体)。"""
    slots = family.get("faces") or {}
    wanted = _style_slot(bold, italic)
    if wanted in slots:
        return slots[wanted], False, False
    order = {"boldItalic": ["bold", "italic", "regular"], "bold": ["regular", "boldItalic", "italic"],
             "italic": ["regular", "boldItalic", "bold"], "regular": ["italic", "bold", "boldItalic"]}[wanted]
    for slot in order:
        if slot in slots:
            face = faces.get(slots[slot], {})
            return slots[slot], bold and not face.get("bold"), italic and not face.get("italic")
    return None, bold, italic


def resolve_font(key: str, bold: bool = False, italic: bool = False) -> tuple[FontChoice, str | None]:
    """字体键（旧键 hei/song/… 或 fam:<家族名>）→ FontChoice；第二项为需要提示的说明（找不到字体时）。"""
    key = str(key or "hei")
    if not key.startswith("fam:"):
        key = key if key in SYSTEM_FONTS else "hei"
        if not bold and not italic:
            # 旧行为：直接按 SYSTEM_FONTS 的文件列表嵌入（输出与 v0.7.3 一致）
            return FontChoice(key, FONT_LABELS.get(key, key), legacy=key), None
        base, key_bold = _legacy_base(key)
        bold = bold or key_bold
        family_name = LEGACY_FAMILY.get(base)
        try:
            catalog = font_catalog() if family_name else None
        except Exception:
            catalog = None
        family = next((f for f in catalog["families"] if f["key"].lower() == f"fam:{family_name}".lower()), None) if catalog else None
        if family is not None:
            face_id, fake_bold, fake_italic = _choose_face(family, catalog["faces"], bold, italic)
            face = catalog["faces"].get(face_id) if face_id else None
            if face is not None and Path(face["path"]).is_file():
                return FontChoice(f"face:{face_id}", FONT_LABELS.get(base, base), Path(face["path"]), int(face["index"]),
                                  fake_bold=fake_bold, fake_italic=fake_italic), None
        # 字体目录不可用时：旧键表里有真粗体文件（微软雅黑 / Times / Arial）就用它
        legacy_bold = f"{base}-bold"
        fonts_dir = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
        if bold and legacy_bold in SYSTEM_FONTS and (fonts_dir / SYSTEM_FONTS[legacy_bold][0]).is_file():
            return FontChoice(legacy_bold, FONT_LABELS.get(legacy_bold, legacy_bold), legacy=legacy_bold, fake_italic=italic), None
        return FontChoice(base, FONT_LABELS.get(base, base), legacy=base, fake_bold=bold, fake_italic=italic), None
    catalog = font_catalog()
    family = next((f for f in catalog["families"] if f["key"].lower() == key.lower()), None)
    if family is not None:
        face_id, fake_bold, fake_italic = _choose_face(family, catalog["faces"], bold, italic)
        face = catalog["faces"].get(face_id) if face_id else None
        if face is not None and Path(face["path"]).is_file():
            return FontChoice(f"face:{face_id}", family["label"], Path(face["path"]), int(face["index"]),
                              fake_bold=fake_bold, fake_italic=fake_italic), None
    fallback, _ = resolve_font("hei", bold, italic)
    return fallback, f"找不到字体“{key[4:]}”（可能已卸载），已改用{fallback.label}。"


_FAMILY_INDEX: dict[str, str] | None = None


def _norm_font_name(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower())


def guess_font_family(name: str, font_key: str | None = None) -> str:
    """PDF 字体名（如 TimesNewRomanPS-BoldMT、SimSun,Bold）→ 本机已安装的家族键 fam:…；找不到时退回旧键对应的家族，再不行返回空串。"""
    global _FAMILY_INDEX
    try:
        catalog = font_catalog()
    except Exception:
        return ""
    if _FAMILY_INDEX is None:
        index: dict[str, str] = {}
        for family in catalog["families"]:
            index.setdefault(_norm_font_name(family["key"][4:]), family["key"])
        for face in catalog["faces"].values():
            if face.get("psName"):
                index.setdefault(_norm_font_name(face["psName"]), f"fam:{face['family']}")
        _FAMILY_INDEX = index
    base = re.sub(r"[,-](bold|italic|oblique|regular|roman|medium|light|bd|it|bi|b|i)\w*$", "", name, flags=re.I)
    base = re.sub(r"(PSMT|PS|MT)$", "", base)
    for candidate in (name, base, re.sub(r"_?GB2312$", "", base, flags=re.I)):
        found = _FAMILY_INDEX.get(_norm_font_name(candidate))
        if found:
            return found
    legacy = LEGACY_FAMILY.get(_legacy_base(font_key or "")[0])
    if legacy:
        found = _FAMILY_INDEX.get(_norm_font_name(legacy))
        if found:
            return found
    return ""


class EmbeddedFont:
    def __init__(self, pdf, key: str, chars: set[str], path: Path | None = None, index: int = 0, label: str | None = None):
        from fontTools import subset
        from fontTools.ttLib import TTFont

        if path is None:
            fonts_dir = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
            path = next((fonts_dir / name for name in SYSTEM_FONTS.get(key, []) if (fonts_dir / name).is_file()), None)
            if path is None:
                path = next((fonts_dir / name for name in SYSTEM_FONTS["yahei"] + SYSTEM_FONTS["hei"] + SYSTEM_FONTS["song"] if (fonts_dir / name).is_file()), None)
            if path is None:
                raise ValueError("找不到可用的系统字体（微软雅黑 / 黑体 / 宋体）")
        self.key = key
        self.label = label or FONT_LABELS.get(key, key)
        font = TTFont(str(path), fontNumber=index, lazy=False) if path.suffix.lower() == ".ttc" else TTFont(str(path), lazy=False)
        if "glyf" not in font:
            raise ValueError(f"系统字体不是 TrueType 轮廓：{path.name}")
        units0 = font["head"].unitsPerEm
        post = font["post"] if "post" in font else None
        os2 = font["OS/2"] if "OS/2" in font else None
        # 下划线 / 删除线位置（em 比例）：取字体自带的值，缺省时用常见值
        self.underline = (post.underlinePosition / units0) if post is not None and post.underlinePosition else -0.12
        self.strike = (os2.yStrikeoutPosition / units0) if os2 is not None and getattr(os2, "yStrikeoutPosition", 0) else 0.3
        variable = "fvar" in font
        cmap = font.getBestCmap() or {}
        wanted = {ord(ch) for ch in chars if ch.strip() or ch == " "} | {32}
        self.missing = {chr(cp) for cp in wanted if cp not in cmap}
        options = subset.Options()
        options.layout_features = []
        options.name_IDs = [1, 2, 4, 6]
        options.hinting = False
        options.notdef_outline = True
        options.recalc_bounds = True
        if variable:
            # 可变字体：PDF 只用默认字形（glyf 里就是默认实例），去掉变体表
            options.drop_tables = list(options.drop_tables) + ["fvar", "gvar", "avar", "STAT", "HVAR", "VVAR", "MVAR", "cvar"]
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=[cp for cp in wanted if cp in cmap])
        subsetter.subset(font)
        units = font["head"].unitsPerEm
        new_cmap = font.getBestCmap() or {}
        self.gid: dict[str, int] = {}
        self.widths: dict[int, float] = {}
        for cp, glyph_name in new_cmap.items():
            gid = font.getGlyphID(glyph_name)
            self.gid[chr(cp)] = gid
            self.widths[gid] = font["hmtx"][glyph_name][0] * 1000 / units
        out = BytesIO()
        font.save(out)
        data = out.getvalue()
        tag = "".join(chr(65 + (b % 26)) for b in zlib.crc32(data).to_bytes(4, "big") + b"DB")[:6]
        ps_name = re.sub(r"[^A-Za-z0-9-]", "", font["name"].getDebugName(6) or path.stem) or "DocBoxFont"
        base = Name(f"/{tag}+{ps_name}")
        hhea = font["hhea"]
        head = font["head"]
        scale = 1000 / units
        self.ascent = hhea.ascent * scale / 1000
        self.descent = hhea.descent * scale / 1000
        descriptor = Dictionary(
            Type=Name.FontDescriptor, FontName=base, Flags=4,
            FontBBox=Array([round(head.xMin * scale), round(head.yMin * scale), round(head.xMax * scale), round(head.yMax * scale)]),
            ItalicAngle=0, Ascent=round(hhea.ascent * scale), Descent=round(hhea.descent * scale),
            CapHeight=round(hhea.ascent * scale * 0.8), StemV=80,
            FontFile2=pikepdf.Stream(pdf, data),
        )
        widths = Array()
        for gid in sorted(self.widths):
            widths.append(gid)
            widths.append(Array([round(self.widths[gid], 2)]))
        cid_font = Dictionary(
            Type=Name.Font, Subtype=Name.CIDFontType2, BaseFont=base,
            CIDSystemInfo=Dictionary(Registry=String("Adobe"), Ordering=String("Identity"), Supplement=0),
            FontDescriptor=pdf.make_indirect(descriptor), DW=1000, W=widths, CIDToGIDMap=Name.Identity,
        )
        self.dict = pdf.make_indirect(Dictionary(
            Type=Name.Font, Subtype=Name.Type0, BaseFont=base, Encoding=Name("/Identity-H"),
            DescendantFonts=Array([pdf.make_indirect(cid_font)]), ToUnicode=pikepdf.Stream(pdf, self._to_unicode()),
        ))

    def _to_unicode(self) -> bytes:
        entries = sorted((gid, ch) for ch, gid in self.gid.items())
        lines = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
                 "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
                 "/CMapName /Adobe-Identity-UCS def", "/CMapType 2 def", "1 begincodespacerange", "<0000> <FFFF>", "endcodespacerange"]
        for start in range(0, len(entries), 100):
            chunk = entries[start:start + 100]
            lines.append(f"{len(chunk)} beginbfchar")
            for gid, ch in chunk:
                lines.append(f"<{gid:04X}> <{ch.encode('utf-16-be').hex().upper()}>")
            lines.append("endbfchar")
        lines += ["endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end"]
        return "\n".join(lines).encode("ascii")

    def width(self, ch: str) -> float:
        return self.widths.get(self.gid.get(ch, 0), 1000) / 1000

    def encode(self, text: str) -> bytes:
        return b"".join(self.gid.get(ch, 0).to_bytes(2, "big") for ch in text if ch in self.gid)


# ---------------------------------------------------------------- 编辑器

class Editor:
    def __init__(self, pdf, all_text: str):
        self.pdf = pdf
        self.all_chars = set(all_text)
        self.embedded: dict[str, EmbeddedFont] = {}
        self.wrapped: set[int] = set()
        self.notices: list[tuple[str, str]] = []
        self.counts: dict[str, int] = {}

    def font(self, key: str) -> EmbeddedFont:
        if key not in self.embedded:
            self.embedded[key] = EmbeddedFont(self.pdf, key, self.all_chars)
        return self.embedded[key]

    def font_for(self, choice: FontChoice) -> EmbeddedFont:
        if choice.legacy:
            return self.font(choice.legacy)
        if choice.cache_key not in self.embedded:
            self.embedded[choice.cache_key] = EmbeddedFont(self.pdf, choice.cache_key, self.all_chars, choice.path, choice.index, choice.label)
        return self.embedded[choice.cache_key]

    def _gstate(self, page, opacity: float) -> Name | None:
        """不透明度 < 1 时返回 ExtGState 资源名（填充 ca 与描边 CA 一起设置）。"""
        if opacity >= 0.999:
            return None
        value = round(max(0.0, opacity), 3)
        if not hasattr(self, "_gstates"):
            self._gstates: dict[float, object] = {}
        if value not in self._gstates:
            self._gstates[value] = self.pdf.make_indirect(Dictionary(Type=Name.ExtGState, ca=value, CA=value))
        return self._resource_name(page, "/ExtGState", self._gstates[value], "DBGS")

    def _resolve(self, key, bold: bool, italic: bool) -> FontChoice:
        choice, warning = resolve_font(str(key or "hei"), bold, italic)
        if warning:
            self.notice("edit-font-fallback", warning)
        return choice

    def _embedded_runs(self, page, choice: FontChoice, text: str, size: float, bold: bool, italic: bool, th: float = 1.0) -> list[dict]:
        """把文字切成若干段：主字体没有的字（如西文字体里的汉字）依次用微软雅黑 / 黑体 / 宋体补上。"""
        primary = self.font_for(choice)
        fonts: list[tuple[EmbeddedFont, FontChoice]] = [(primary, choice)]
        runs: list[dict] = []
        missing: set[str] = set()
        for ch in text:
            if not (ch.strip() or ch == " "):
                continue  # 制表符等控制字符：与旧版一样直接略过
            target = next(((font, item) for font, item in fonts if ch in font.gid), None)
            if target is None and ch not in missing:
                for key in ("yahei", "hei", "song"):
                    fallback = resolve_font(key, bold, italic)[0]
                    if any(item.cache_key == fallback.cache_key for _, item in fonts):
                        continue
                    try:
                        font = self.font_for(fallback)
                    except Exception:
                        continue
                    fonts.append((font, fallback))
                    if ch in font.gid:
                        target = (font, fallback)
                        break
            if target is None:
                missing.add(ch)
                continue
            font, item = target
            if not runs or runs[-1]["font"] is not font:
                runs.append({"font": font, "name": self._resource_name(page, "/Font", font.dict, "DBF"), "text": "", "data": b"", "advs": [],
                             "fb": item.fake_bold, "fi": item.fake_italic})
            run = runs[-1]
            run["text"] += ch
            run["data"] += font.encode(ch)
            run["advs"].append(font.width(ch) * size * th)
        missing = {ch for ch in missing if ch.strip()}
        if missing:
            self.notice("edit-missing-glyph", f"{primary.label}中没有这些字符，未能写入：{''.join(sorted(missing))}")
        return runs

    def _write_lines(self, page, lines: list, size: float, axes, fill_ops: list, rgb, *, default_name: Name | None = None,
                     opacity: float = 1.0, ls: float = 0.0, th: float = 1.0, tw: float = 0.0, rise: float = 0.0, mode: int = 0,
                     underline: bool = False, strike: bool = False, decor=(-0.12, 0.3)) -> list:
        """写若干行文字（同一字号、方向）。lines = [((x, y) 基线起点, runs)]；runs 见 _embedded_runs。

        ls：每个字后追加的间距（用户空间 pt）；th：水平缩放；axes：文字 x / y 轴在用户空间的单位向量 (a, b, c, d)。
        """
        a, b, c, d = axes
        slant = math.tan(math.radians(12))
        has_fake_bold = any(run["fb"] for _, runs in lines for run in runs) or mode in (1, 2, 5, 6)
        ops = [ContentStreamInstruction([], Operator("q"))]
        gs_name = self._gstate(page, opacity)
        if gs_name is not None:
            ops.append(ContentStreamInstruction([gs_name], Operator("gs")))
        for op, args in fill_ops:
            ops.append(ContentStreamInstruction(list(args), Operator(op)))
        if has_fake_bold:
            ops.append(ContentStreamInstruction(list(rgb), Operator("RG")))
            ops.append(ContentStreamInstruction([round(size * 0.03, 4)], Operator("w")))
        ops.append(ContentStreamInstruction([], Operator("BT")))
        first_name = default_name or next((run["name"] for _, runs in lines for run in runs), None)
        current_name = first_name
        if first_name is not None:
            ops.append(ContentStreamInstruction([first_name, size], Operator("Tf")))
        if abs(th - 1) > 1e-6:
            ops.append(ContentStreamInstruction([round(th * 100, 4)], Operator("Tz")))
        if abs(ls) > 1e-6:
            ops.append(ContentStreamInstruction([round(ls / th, 4)], Operator("Tc")))
        if abs(tw) > 1e-6:
            ops.append(ContentStreamInstruction([round(tw / th, 4)], Operator("Tw")))
        if abs(rise) > 1e-6:
            ops.append(ContentStreamInstruction([round(rise, 4)], Operator("Ts")))
        current_mode = 0
        if mode != 0:
            ops.append(ContentStreamInstruction([mode], Operator("Tr")))
            current_mode = mode
        decorations = []
        for point, runs in lines:
            if not runs:
                ops.append(ContentStreamInstruction([a, b, c, d, point[0], point[1]], Operator("Tm")))
                ops.append(ContentStreamInstruction([String(b"")], Operator("Tj")))
                continue
            u = 0.0
            current_fi = None
            for run in runs:
                if run["fi"] != current_fi:
                    px, py = point[0] + a * u, point[1] + b * u
                    if u:
                        px, py = round(px, 3), round(py, 3)
                    if run["fi"]:
                        matrix = [a, b, round(c + slant * a, 6), round(d + slant * b, 6), px, py]
                    else:
                        matrix = [a, b, c, d, px, py]
                    ops.append(ContentStreamInstruction(matrix, Operator("Tm")))
                    current_fi = run["fi"]
                if run["name"] != current_name:
                    ops.append(ContentStreamInstruction([run["name"], size], Operator("Tf")))
                    current_name = run["name"]
                run_mode = 2 if run["fb"] else mode
                if run_mode != current_mode:
                    ops.append(ContentStreamInstruction([run_mode], Operator("Tr")))
                    current_mode = run_mode
                ops.append(ContentStreamInstruction([String(run["data"])], Operator("Tj")))
                u += sum(run["advs"]) + ls * len(run["advs"])
            width = u - ls
            if width > 0:
                text = "".join(run.get("text", "") for run in runs)
                cjk = any(ord(ch) > 0x2E7F for ch in text)
                if underline:
                    decorations.append((point, width, max(-0.25, min(-0.06, decor[0])) * size))
                if strike:
                    decorations.append((point, width, (0.35 if cjk else max(0.2, min(0.45, decor[1]))) * size))
        ops.append(ContentStreamInstruction([], Operator("ET")))
        if decorations:
            ops += self._decoration_ops(decorations, (a, b), (c, d), rgb, size)
        ops.append(ContentStreamInstruction([], Operator("Q")))
        return ops

    @staticmethod
    def _decoration_ops(decorations, direction, normal, rgb, size) -> list:
        """下划线 / 删除线：与文字同色的线段，线宽约字号的 6%。decorations = [(基线起点, 长度, 法向偏移)]。"""
        ops = [ContentStreamInstruction(list(rgb), Operator("RG")), ContentStreamInstruction([round(size * 0.06, 4)], Operator("w")),
               ContentStreamInstruction([0], Operator("J"))]
        for (x, y), length, offset in decorations:
            x0, y0 = x + normal[0] * offset, y + normal[1] * offset
            x1, y1 = x0 + direction[0] * length, y0 + direction[1] * length
            ops.append(ContentStreamInstruction([round(x0, 3), round(y0, 3)], Operator("m")))
            ops.append(ContentStreamInstruction([round(x1, 3), round(y1, 3)], Operator("l")))
            ops.append(ContentStreamInstruction([], Operator("S")))
        return ops

    def notice(self, code: str, text: str):
        if (code, text) not in self.notices:
            self.notices.append((code, text))

    # --- 页面内容读写
    def _resource_name(self, page, category: str, obj, prefix: str) -> Name:
        resources = page.obj.get("/Resources")
        if resources is None:
            resources = page.obj["/Resources"] = Dictionary()
        group = resources.get(category)
        if group is None:
            resources[category] = Dictionary()
            group = resources[category]
        for key in group.keys():
            existing = group[key]
            if existing.is_indirect and obj.is_indirect and existing.objgen == obj.objgen:
                return Name(key)
        index = 1
        while f"/{prefix}{index}" in group:
            index += 1
        name = Name(f"/{prefix}{index}")
        group[name] = obj
        return name

    def _ensure_wrapped(self, page_index: int, instructions: list) -> list:
        """首次追加内容前，把原内容包进 q … Q，避免遗留的图形状态影响新内容。"""
        if page_index in self.wrapped:
            return instructions
        self.wrapped.add(page_index)
        return [ContentStreamInstruction([], Operator("q"))] + instructions + [ContentStreamInstruction([], Operator("Q"))]

    def _append(self, page_index: int, scan: PageScan, extra: list):
        instructions = self._ensure_wrapped(page_index, scan.instructions)
        page = self.pdf.pages[page_index]
        page.obj["/Contents"] = self.pdf.make_stream(pikepdf.unparse_content_stream(instructions + extra))

    # --- 文字
    def replace_text(self, page_index: int, op: dict):
        page = self.pdf.pages[page_index]
        scan = PageScan(self.pdf, page)
        lines = group_lines(scan.glyphs)
        target = [float(v) for v in op.get("bbox") or []]
        old_text = str(op.get("text") or "")
        new_text = str(op.get("newText") or "").replace("\r", "").replace("\n", " ")
        candidates = [line for line in lines if len(target) == 4 and _iou(line.bbox, target) > 0.3]
        candidates.sort(key=lambda line: (line.text != old_text, -_iou(line.bbox, target)))
        if not candidates:
            raise ValueError(f"第 {page_index + 1} 页找不到要修改的文字：{old_text[:20]}")
        line = candidates[0]
        style_spec = op.get("style") if isinstance(op.get("style"), dict) else None
        dx, dy = _f(op.get("dx")), _f(op.get("dy"))
        if style_spec or abs(dx) > 1e-6 or abs(dy) > 1e-6:
            # v0.7.4：改样式 / 整行平移（没有 style 与 dx/dy 时走下面的旧逻辑，行为不变）
            self._restyle_line(page_index, scan, line, new_text, style_spec or {}, dx, dy, bool(op.get("allowCover")))
            return
        if line.text == new_text:
            return
        if not line.editable:
            if not op.get("allowCover"):
                raise ValueError(f"第 {page_index + 1} 页“{line.text[:16]}”无法从内容中删除（{line.reason}），需要确认后才能遮盖覆写")
            self._cover_and_write(page_index, scan, line, new_text)
            return
        chars = line.chars
        old = line.text
        prefix = 0
        while prefix < min(len(old), len(new_text)) and old[prefix] == new_text[prefix]:
            prefix += 1
        suffix = 0
        while suffix < min(len(old), len(new_text)) - prefix and old[len(old) - 1 - suffix] == new_text[len(new_text) - 1 - suffix]:
            suffix += 1
        old_mid = chars[prefix:len(chars) - suffix]
        new_mid = new_text[prefix:len(new_text) - suffix]
        tail = chars[len(chars) - suffix:]
        if old_mid:
            anchor = old_mid[0]["u0"]
            old_end = tail[0]["u0"] if tail else old_mid[-1]["u1"]
        else:
            anchor = chars[prefix - 1]["u1"] if prefix > 0 else chars[0]["u0"]
            old_end = tail[0]["u0"] if tail else anchor
        # 新文字的参考字形：改动处的第一个字形，否则取相邻字形
        ref_char = next((c for c in old_mid if c["glyph"] is not None), None) or next((c for c in reversed(chars[:prefix]) if c["glyph"] is not None), None) or next(c for c in chars if c["glyph"] is not None)
        ref: Glyph = ref_char["glyph"]
        segments: list[dict] = []
        new_width = 0.0
        if new_mid:
            codes = ref.font.encode(new_mid) if ref.font.editable else None
            if codes is not None:
                segment = self._segment_original(ref, codes, anchor, line)
            else:
                key = similar_font_key(ref.font.name, ref.font.bold, new_mid)
                embedded = self.font(key)
                if embedded.missing & set(new_mid):
                    self.notice("edit-missing-glyph", f"{embedded.label}中没有这些字符，未能写入：{''.join(sorted(embedded.missing & set(new_mid)))}")
                self.notice("edit-font-fallback", f"原字体（{ref.font.name}）不含新文字的字形，已用相近的{embedded.label}写入，外观可能略有差异。")
                segment = self._segment_embedded(page, ref, embedded, new_mid, anchor, line)
            segments.append(segment)
            new_width = segment["width"]
        delta = (anchor + new_width) - old_end
        delete = {(c["glyph"].op, c["glyph"].slot) for c in old_mid if c["glyph"] is not None}
        if tail and abs(delta) > 0.02 * line.size:
            delete |= {(c["glyph"].op, c["glyph"].slot) for c in tail if c["glyph"] is not None}
            segments.extend(self._segments_shifted(tail, delta, line))
        instructions = self._delete_glyphs(scan, delete)
        extra = []
        for segment in segments:
            extra.extend(segment["ops"])
        scan.instructions = instructions
        self._append(page_index, scan, extra)
        self.counts["replace-text"] = self.counts.get("replace-text", 0) + 1

    def _restyle_line(self, page_index: int, scan: PageScan, line: Line, new_text: str, spec: dict, dx: float, dy: float, allow_cover: bool):
        """整行改样式 / 平移：删除原字形，在（原位置 + dx, dy）按样式重写。未指定的样式沿用原行。

        - 文字不变、字体不变（只改字号 / 颜色 / 粗斜体 / 间距 / 透明度 / 位置）：沿用原字体与原字形间距逐字重写；
        - 否则写成一段新文字：指定了字体用该字体；没指定时原字体能编码就沿用，不能就用相近系统字体。
        """
        page = self.pdf.pages[page_index]
        info = line.style()
        style = _text_style(spec)
        want_bold = bool(spec["bold"]) if spec.get("bold") is not None else info["bold"]
        want_italic = bool(spec["italic"]) if spec.get("italic") is not None else info["italic"]
        size = max(1.0, min(400.0, _f(spec.get("size")))) if spec.get("size") is not None and _f(spec.get("size")) > 0 else line.size
        rgb_override = _hex_rgb(spec.get("color")) if spec.get("color") else None
        letter = style["letterSpacing"] if spec.get("letterSpacing") is not None else None
        start = min(item["u0"] for item in line.chars)
        origin = line.point(start)
        origin = (origin[0] + dx, origin[1] + dy)
        font_given = spec.get("font")
        downgrade = (not want_bold and info["fontBold"]) or (not want_italic and info["fontItalic"])
        if not line.editable:
            if not allow_cover:
                raise ValueError(f"第 {page_index + 1} 页“{line.text[:16]}”无法从内容中删除（{line.reason}），需要确认后才能遮盖覆写")
            x1, y1, x2, y2 = line.bbox
            pad = 0.08 * line.size
            extra = [
                ContentStreamInstruction([], Operator("q")),
                ContentStreamInstruction([1, 1, 1], Operator("rg")),
                ContentStreamInstruction([x1 - pad, y1 - pad, x2 - x1 + 2 * pad, y2 - y1 + 2 * pad], Operator("re")),
                ContentStreamInstruction([], Operator("f")),
                ContentStreamInstruction([], Operator("Q")),
            ]
            if new_text.strip():
                extra += self._styled_new_text(page, line, new_text, origin, size, style, want_bold, want_italic, rgb_override, letter,
                                               font_given, use_original=False)
            self.notice("edit-covered", f"第 {page_index + 1} 页“{line.text[:16]}”无法从内容中删除（{line.reason}），经用户确认已用白色遮盖并覆写。原文仍保留在文件中，可被复制、搜索或提取。")
            self._append(page_index, scan, extra)
            self.counts["covered"] = self.counts.get("covered", 0) + 1
            return
        if new_text == line.text and not font_given and not downgrade:
            extra = self._restyled_glyphs(page, line, size / (line.size or 1.0), (dx, dy), style, want_bold, want_italic, rgb_override, letter)
        elif new_text.strip():
            extra = self._styled_new_text(page, line, new_text, origin, size, style, want_bold, want_italic, rgb_override, letter,
                                          font_given, use_original=not downgrade)
        else:
            extra = []
        delete = {(g.op, g.slot) for g in line.glyphs}
        scan.instructions = self._delete_glyphs(scan, delete)
        self._append(page_index, scan, extra)
        self.counts["replace-text"] = self.counts.get("replace-text", 0) + 1

    @staticmethod
    def _line_axes(glyph: Glyph, keep_skew: bool):
        """原文字矩阵的方向（单位化）。keep_skew=False 时去掉斜切，让 y 轴与 x 轴垂直（保持原来的左右手方向）。"""
        a, b, c, d = glyph.trm_lin
        sx, sy = math.hypot(a, b) or 1.0, math.hypot(c, d) or 1.0
        u = (a / sx, b / sx)
        v = (c / sy, d / sy)
        skew = abs(u[0] * v[0] + u[1] * v[1]) > 0.1
        if skew and not keep_skew:
            cross = u[0] * v[1] - u[1] * v[0]
            v = (-u[1], u[0]) if cross >= 0 else (u[1], -u[0])
        return (round(u[0], 6), round(u[1], 6), round(v[0], 6), round(v[1], 6)), sx, sy, skew

    def _styled_new_text(self, page, line: Line, text: str, origin, size: float, style: dict, want_bold: bool, want_italic: bool,
                         rgb_override, letter, font_given, use_original: bool) -> list:
        """把整行写成一段新文字（字体：指定的 / 原字体 / 相近系统字体）。"""
        ref = line.glyphs[0]
        gs, ts = ref.state
        info = line.style()
        fill_ops = [("rg", list(rgb_override))] if rgb_override else list(gs.fill)
        rgb = rgb_override or _hex_rgb(_fill_hex(gs.fill))
        base_mode = ts.mode if ts.mode in (0, 3, 4, 7) else 0
        codes = None
        if not font_given and use_original and ref.font.editable and not line.reason:
            codes = ref.font.encode(text)
        if codes is not None:
            # 沿用原字体：原字体缺的粗 / 斜用假粗体 / 斜切补上；原来就是斜切的保持斜切
            axes, sx, sy, skew = self._line_axes(ref, keep_skew=want_italic)
            th = ts.th * sx / sy
            tw_user = ts.tw * ts.th * sx
            advs = []
            for code in codes:
                space = tw_user if (not ref.font.two_byte and code == 32) else 0.0
                advs.append(ref.font.width(code) * size * th + space)
            run = {"name": Name(ref.font_key), "text": text, "data": b"".join(ref.font.code_bytes(code) for code in codes), "advs": advs,
                   "fb": want_bold and not info["fontBold"], "fi": want_italic and not info["fontItalic"] and not skew}
            ls = letter if letter is not None else ts.tc * ts.th * sx
            rise = ts.rise * sy * size / (line.size or size)
            return self._write_lines(page, [(origin, [run])], size, axes, fill_ops, rgb, opacity=style["opacity"], ls=ls, th=th,
                                     tw=tw_user if not ref.font.two_byte else 0.0, rise=rise, mode=base_mode,
                                     underline=style["underline"], strike=style["strike"])
        if font_given:
            choice = self._resolve(font_given, want_bold, want_italic)
        else:
            key = similar_font_key(ref.font.name, False, text)
            choice = self._resolve(key, want_bold, want_italic)
            self.notice("edit-font-fallback", f"原字体（{ref.font.name}）不含新文字的字形，已用相近的{choice.label}写入，外观可能略有差异。")
        axes, sx, sy, _ = self._line_axes(ref, keep_skew=False)
        th = ts.th * sx / sy
        runs = self._embedded_runs(page, choice, text, size, want_bold, want_italic, th=th)
        primary = self.font_for(choice)
        ls = letter if letter is not None else ts.tc * ts.th * sx
        return self._write_lines(page, [(origin, runs)], size, axes, fill_ops, rgb, opacity=style["opacity"], ls=ls, th=th, mode=base_mode,
                                 underline=style["underline"], strike=style["strike"], decor=(primary.underline, primary.strike))

    def _restyled_glyphs(self, page, line: Line, k: float, shift, style: dict, want_bold: bool, want_italic: bool, rgb_override, letter) -> list:
        """文字与字体不变：按原字形与原间距逐组重写（字号按 k 缩放），套用颜色 / 粗斜体 / 间距 / 透明度 / 平移。"""
        slant = math.tan(math.radians(12))
        chars = [item for item in line.chars if item["glyph"] is not None]
        start = min(item["u0"] for item in line.chars)
        groups: list[list[dict]] = []
        for item in chars:
            glyph = item["glyph"]
            if groups and groups[-1][0]["glyph"].font is glyph.font and groups[-1][0]["glyph"].size == glyph.size and groups[-1][0]["glyph"].font_key == glyph.font_key:
                groups[-1].append(item)
            else:
                groups.append([item])
        ops = [ContentStreamInstruction([], Operator("q"))]
        gs_name = self._gstate(page, style["opacity"])
        if gs_name is not None:
            ops.append(ContentStreamInstruction([gs_name], Operator("gs")))
        before = 0
        end_u = start
        first_rgb = None
        for group in groups:
            ref: Glyph = group[0]["glyph"]
            gs, ts = ref.state
            axes, sx, sy, skew = self._line_axes(ref, keep_skew=want_italic)
            a, b, c, d = axes
            if want_italic and not ref.font.italic and not skew:
                c, d = round(c + slant * a, 6), round(d + slant * b, 6)
            th = ts.th * sx / sy
            size_pt = ts.size * sy * k
            tc_user = ts.tc * ts.th * sx
            extra = (letter - tc_user) if letter is not None else 0.0
            tc = (tc_user * k + extra) / th
            tw = ts.tw * ts.th * sx * k / th
            if want_bold:
                mode = 2 if (not ref.font.style_bold and ts.mode in (0, 4)) else (ts.mode if ts.mode in (0, 1, 2, 3, 4, 5, 6, 7) else 0)
            else:
                mode = {1: 0, 2: 0, 5: 4, 6: 4}.get(ts.mode, ts.mode)
            rgb = rgb_override or _hex_rgb(_fill_hex(gs.fill))
            first_rgb = first_rgb or rgb
            fill_ops = [("rg", list(rgb_override))] if rgb_override else list(gs.fill)
            items = Array()
            cursor = group[0]["u0"]
            scale = size_pt * th or 1.0
            for item in group:
                glyph: Glyph = item["glyph"]
                gap = (item["u0"] - cursor) * k
                if abs(gap) > 1e-3:
                    items.append(round(-gap / scale * 1000, 3))
                items.append(String(glyph.font.code_bytes(glyph.code)))
                cursor = item["u0"] + glyph.advance
            u_new = start + (group[0]["u0"] - start) * k + extra * before
            point = line.point(u_new)
            point = (round(point[0] + shift[0], 3), round(point[1] + shift[1], 3))
            block = [ContentStreamInstruction([], Operator("q"))]
            for op, args in fill_ops:
                block.append(ContentStreamInstruction(list(args), Operator(op)))
            if mode in (1, 2, 5, 6):
                block.append(ContentStreamInstruction(list(rgb), Operator("RG")))
                block.append(ContentStreamInstruction([round(abs(size_pt) * 0.03, 4)], Operator("w")))
            block += [
                ContentStreamInstruction([], Operator("BT")),
                ContentStreamInstruction([Name(ref.font_key), round(size_pt, 4)], Operator("Tf")),
                ContentStreamInstruction([round(th * 100, 4)], Operator("Tz")),
                ContentStreamInstruction([round(tc, 4)], Operator("Tc")),
                ContentStreamInstruction([round(tw, 4)], Operator("Tw")),
                ContentStreamInstruction([round(ts.rise * sy * k, 4)], Operator("Ts")),
                ContentStreamInstruction([mode], Operator("Tr")),
                ContentStreamInstruction([a, b, c, d, point[0], point[1]], Operator("Tm")),
                ContentStreamInstruction([items], Operator("TJ")),
                ContentStreamInstruction([], Operator("ET")),
                ContentStreamInstruction([], Operator("Q")),
            ]
            ops += block
            before += len(group)
            last = group[-1]
            end_u = max(end_u, start + (last["u0"] + last["glyph"].advance - start) * k + extra * (before - 1))
        decorations = []
        size = line.size * k
        cjk = any(ord(ch) > 0x2E7F for ch in line.text)
        base = line.point(start)
        base = (base[0] + shift[0], base[1] + shift[1])
        if style["underline"]:
            decorations.append((base, end_u - start, -0.12 * size))
        if style["strike"]:
            decorations.append((base, end_u - start, (0.35 if cjk else 0.3) * size))
        if decorations:
            ops += self._decoration_ops(decorations, line.dir, line.normal, first_rgb or (0, 0, 0), size)
        ops.append(ContentStreamInstruction([], Operator("Q")))
        return ops

    def _text_block(self, ref: Glyph, font_name: Name, size: float, point, items: Array, mode: int | None = None, tw: float | None = None) -> list:
        gs, ts = ref.state
        a, b, c, d = ref.trm_lin
        ops = [ContentStreamInstruction([], Operator("q"))]
        for op, args in gs.fill:
            ops.append(ContentStreamInstruction(list(args), Operator(op)))
        ops += [
            ContentStreamInstruction([], Operator("BT")),
            ContentStreamInstruction([font_name, size], Operator("Tf")),
            ContentStreamInstruction([round(ts.th * 100, 4)], Operator("Tz")),
            ContentStreamInstruction([ts.tc], Operator("Tc")),
            ContentStreamInstruction([ts.tw if tw is None else tw], Operator("Tw")),
            ContentStreamInstruction([ts.rise], Operator("Ts")),
            ContentStreamInstruction([ts.mode if mode is None else mode], Operator("Tr")),
            ContentStreamInstruction([a, b, c, d, point[0], point[1]], Operator("Tm")),
            ContentStreamInstruction([items], Operator("TJ")),
            ContentStreamInstruction([], Operator("ET")),
            ContentStreamInstruction([], Operator("Q")),
        ]
        return ops

    def _segment_original(self, ref: Glyph, codes: list[int], anchor: float, line: Line) -> dict:
        _, ts = ref.state
        scale_x = math.hypot(ref.trm_lin[0], ref.trm_lin[1])
        width = 0.0
        for code in codes:
            space = ts.tw if (not ref.font.two_byte and code == 32) else 0.0
            width += (ref.font.width(code) * ts.size + ts.tc + space) * ts.th * scale_x
        data = b"".join(ref.font.code_bytes(code) for code in codes)
        return {"width": width, "ops": self._text_block(ref, Name(ref.font_key), ts.size, line.point(anchor), Array([String(data)]))}

    def _segment_embedded(self, page, ref: Glyph, embedded: EmbeddedFont, text: str, anchor: float, line: Line, mode: int | None = None) -> dict:
        _, ts = ref.state
        name = self._resource_name(page, "/Font", embedded.dict, "DBF")
        scale_x = math.hypot(ref.trm_lin[0], ref.trm_lin[1])
        width = sum((embedded.width(ch) * ts.size + ts.tc) * ts.th * scale_x for ch in text if ch in embedded.gid)
        # 字间距 Tw 只对单字节空格生效，Identity-H 下不起作用，这里写 0 以免误差
        block = self._text_block(ref, name, ts.size, line.point(anchor), Array([String(embedded.encode(text))]), mode=mode, tw=0)
        return {"width": width, "ops": block}

    def _segments_shifted(self, tail: list[dict], delta: float, line: Line) -> list[dict]:
        """同一行改动处之后的字形：用各自原字体按新位置重写，内部间距保持不变。"""
        groups: list[list[dict]] = []
        for item in tail:
            glyph = item["glyph"]
            if glyph is None:
                continue
            if groups and groups[-1][0]["glyph"].font is glyph.font and groups[-1][0]["glyph"].size == glyph.size and groups[-1][0]["glyph"].font_key == glyph.font_key:
                groups[-1].append(item)
            else:
                groups.append([item])
        segments = []
        for group in groups:
            ref: Glyph = group[0]["glyph"]
            _, ts = ref.state
            scale_x = math.hypot(ref.trm_lin[0], ref.trm_lin[1]) or 1.0
            items = Array()
            cursor = group[0]["u0"]
            for item in group:
                glyph: Glyph = item["glyph"]
                gap = item["u0"] - cursor
                if abs(gap) > 1e-3:
                    items.append(round(-gap / scale_x / (ts.size * ts.th) * 1000, 3))
                items.append(String(glyph.font.code_bytes(glyph.code)))
                cursor = item["u0"] + glyph.advance
            segments.append({"width": 0.0, "ops": self._text_block(ref, Name(ref.font_key), ts.size, line.point(group[0]["u0"] + delta), items)})
        return segments

    def _delete_glyphs(self, scan: PageScan, delete: set[tuple[int, int]]) -> list:
        by_op: dict[int, set[int]] = {}
        for op_index, slot in delete:
            by_op.setdefault(op_index, set()).add(slot)
        glyph_state = {(g.op, g.slot): g for g in scan.glyphs if not g.in_form}
        result = []
        for index, item in enumerate(scan.instructions):
            if index not in by_op or isinstance(item, ContentStreamInlineImage):
                result.append(item)
                continue
            op = str(item.operator)
            args = list(item.operands)
            slots = by_op[index]
            sample = next(glyph_state[(index, s)] for s in slots if (index, s) in glyph_state)
            font, ts = sample.font, sample.state[1]
            operands = args[-1]
            parts = list(operands) if isinstance(operands, Array) else [operands]
            new_items: list = []
            slot = 0
            for part in parts:
                if isinstance(part, String):
                    kept = b""
                    for raw, code in font.codes(bytes(part)):
                        if slot in slots:
                            if kept:
                                new_items.append(String(kept))
                                kept = b""
                            space = ts.tw if (not font.two_byte and code == 32) else 0.0
                            new_items.append(-(font.width(code) * 1000 + (ts.tc + space) * 1000 / ts.size))
                        else:
                            kept += raw
                        slot += 1
                    if kept:
                        new_items.append(String(kept))
                else:
                    new_items.append(_f(part))
            merged: list = []
            for value in new_items:
                if not isinstance(value, String) and merged and not isinstance(merged[-1], String):
                    merged[-1] = merged[-1] + value
                else:
                    merged.append(value)
            array = Array([v if isinstance(v, String) else round(v, 3) for v in merged])
            if op == "'":
                result.append(ContentStreamInstruction([], Operator("T*")))
            elif op == '"':
                result.append(ContentStreamInstruction([args[0]], Operator("Tw")))
                result.append(ContentStreamInstruction([args[1]], Operator("Tc")))
                result.append(ContentStreamInstruction([], Operator("T*")))
            result.append(ContentStreamInstruction([array], Operator("TJ")))
        return result

    def _cover_and_write(self, page_index: int, scan: PageScan, line: Line, new_text: str):
        """无法安全删除原字形时：白色遮盖原文所在区域，再写新文字。原文仍在文件中。"""
        page = self.pdf.pages[page_index]
        ref = line.glyphs[0]
        x1, y1, x2, y2 = line.bbox
        pad = 0.08 * line.size
        extra = [
            ContentStreamInstruction([], Operator("q")),
            ContentStreamInstruction([1, 1, 1], Operator("rg")),
            ContentStreamInstruction([x1 - pad, y1 - pad, x2 - x1 + 2 * pad, y2 - y1 + 2 * pad], Operator("re")),
            ContentStreamInstruction([], Operator("f")),
            ContentStreamInstruction([], Operator("Q")),
        ]
        if new_text.strip():
            key = similar_font_key(ref.font.name, ref.font.bold, new_text)
            embedded = self.font(key)
            extra += self._segment_embedded(page, ref, embedded, new_text, line.chars[0]["u0"], line, mode=0)["ops"]
        self.notice("edit-covered", f"第 {page_index + 1} 页“{line.text[:16]}”无法从内容中删除（{line.reason}），经用户确认已用白色遮盖并覆写。原文仍保留在文件中，可被复制、搜索或提取。")
        self._append(page_index, scan, extra)
        self.counts["covered"] = self.counts.get("covered", 0) + 1

    def add_text(self, page_index: int, op: dict):
        """新增文字。(x, y) 是首行基线的起点（用户空间）；有 width 时为文字框左端，align 相对框；无 width 时 align 相对 x 点。

        不带 v0.7.4 新字段时，输出与旧版逐条指令一致（行距仍为 1.3 倍）。
        """
        page = self.pdf.pages[page_index]
        text = str(op.get("text") or "").replace("\r", "")
        if not text.strip():
            return
        size = max(4.0, min(144.0, _f(op.get("size") or 14)))
        style = _text_style(op)
        choice = self._resolve(op.get("font") or "hei", style["bold"], style["italic"])
        primary = self.font_for(choice)
        primary_name = self._resource_name(page, "/Font", primary.dict, "DBF")
        a, b, c, d = _upright(int(page.obj.get("/Rotate", 0) or 0))
        x, y = _f(op.get("x")), _f(op.get("y"))
        rgb = _hex_rgb(op.get("color"))
        line_height = 1.3 if op.get("lineHeight") is None else max(0.5, min(5.0, _f(op.get("lineHeight")) or 1.25))
        align = str(op.get("align") or "left")
        box = _f(op.get("width")) if op.get("width") not in (None, "") else 0.0
        ls = style["letterSpacing"]

        def runs_of(row: str) -> list:
            return self._embedded_runs(page, choice, row, size, style["bold"], style["italic"])

        def width_of(runs: list) -> float:
            count = sum(len(run["advs"]) for run in runs)
            return sum(sum(run["advs"]) for run in runs) + ls * max(0, count - 1)

        rows: list[str] = []
        for paragraph in text.split("\n"):
            rows.extend(_wrap_text(paragraph, box, lambda value: width_of(runs_of(value))) if box > 0 else [paragraph])
        lines = []
        for row_index, row in enumerate(rows):
            runs = runs_of(row)
            offset = 0.0
            if align in ("center", "right"):
                width = width_of(runs)
                span = box if box > 0 else 0.0
                offset = (span - width) / 2 if align == "center" else span - width
                if box <= 0:
                    offset = -width / 2 if align == "center" else -width
            px, py = x + a * offset - c * size * line_height * row_index, y + b * offset - d * size * line_height * row_index
            lines.append(((round(px, 3), round(py, 3)), runs))
        extra = self._write_lines(page, lines, size, (a, b, c, d), [("rg", list(rgb))], rgb, default_name=primary_name,
                                  opacity=style["opacity"], ls=ls, underline=style["underline"], strike=style["strike"],
                                  decor=(primary.underline, primary.strike))
        scan = PageScan(self.pdf, page)
        self._append(page_index, scan, extra)
        self.counts["add-text"] = self.counts.get("add-text", 0) + 1

    # --- 形状
    def add_shape(self, page_index: int, op: dict):
        """矩形 / 椭圆 / 线段，写进页面内容流（不是注释），包在 q … Q 里。line 用 rect 的两个角作端点。"""
        page = self.pdf.pages[page_index]
        shape = str(op.get("shape") or "rect")
        rect = [_f(v) for v in op.get("rect") or []]
        if len(rect) != 4:
            raise ValueError("缺少形状位置")
        if shape not in ("rect", "ellipse", "line"):
            raise ValueError(f"不支持的形状：{shape}")
        stroke = op.get("stroke") or None
        fill = op.get("fill") or None
        if shape == "line" and stroke is None:
            stroke, fill = fill, None
        if shape == "line":
            fill = None
        if stroke is None and fill is None:
            return
        width = max(0.0, _f(op.get("width")) if op.get("width") is not None else 1.5)
        if stroke is not None and width <= 0:
            stroke = None
            if fill is None:
                return
        opacity = max(0.0, min(1.0, _f(op.get("opacity")) if op.get("opacity") is not None else 1.0))
        extra = [ContentStreamInstruction([], Operator("q"))]
        gs_name = self._gstate(page, opacity)
        if gs_name is not None:
            extra.append(ContentStreamInstruction([gs_name], Operator("gs")))
        if stroke is not None:
            extra.append(ContentStreamInstruction(list(_hex_rgb(stroke)), Operator("RG")))
            extra.append(ContentStreamInstruction([round(width, 4)], Operator("w")))
        if fill is not None:
            extra.append(ContentStreamInstruction(list(_hex_rgb(fill)), Operator("rg")))
        x1, y1, x2, y2 = rect
        if shape == "line":
            extra.append(ContentStreamInstruction([1], Operator("J")))
            extra.append(ContentStreamInstruction([round(x1, 3), round(y1, 3)], Operator("m")))
            extra.append(ContentStreamInstruction([round(x2, 3), round(y2, 3)], Operator("l")))
        else:
            left, bottom, right, top = min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)
            if shape == "rect":
                extra.append(ContentStreamInstruction([round(left, 3), round(bottom, 3), round(right - left, 3), round(top - bottom, 3)], Operator("re")))
            else:
                cx, cy, rx, ry = (left + right) / 2, (bottom + top) / 2, (right - left) / 2, (top - bottom) / 2
                kappa = 0.5522847498
                ox, oy = rx * kappa, ry * kappa
                r3 = lambda *values: [round(v, 3) for v in values]
                extra += [
                    ContentStreamInstruction(r3(cx + rx, cy), Operator("m")),
                    ContentStreamInstruction(r3(cx + rx, cy + oy, cx + ox, cy + ry, cx, cy + ry), Operator("c")),
                    ContentStreamInstruction(r3(cx - ox, cy + ry, cx - rx, cy + oy, cx - rx, cy), Operator("c")),
                    ContentStreamInstruction(r3(cx - rx, cy - oy, cx - ox, cy - ry, cx, cy - ry), Operator("c")),
                    ContentStreamInstruction(r3(cx + ox, cy - ry, cx + rx, cy - oy, cx + rx, cy), Operator("c")),
                    ContentStreamInstruction([], Operator("h")),
                ]
        paint = "B" if (stroke is not None and fill is not None) else ("f" if fill is not None else "S")
        extra.append(ContentStreamInstruction([], Operator(paint)))
        extra.append(ContentStreamInstruction([], Operator("Q")))
        if fill is not None and stroke is None and all(v > 0.995 for v in _hex_rgb(fill)):
            self.notice("edit-shape-cover", "白色遮盖只是盖住，底下的文字仍可被复制或搜索。")
        scan = PageScan(self.pdf, page)
        self._append(page_index, scan, extra)
        self.counts["add-shape"] = self.counts.get("add-shape", 0) + 1

    # --- 图片
    def _find_image(self, scan: PageScan, op: dict, page_index: int) -> dict:
        target = [float(v) for v in op.get("bbox") or []]
        candidates = [image for image in scan.images if len(target) == 4 and _iou(image["bbox"], target) > 0.5]
        candidates.sort(key=lambda image: -_iou(image["bbox"], target))
        if not candidates:
            raise ValueError(f"第 {page_index + 1} 页找不到要修改的图片")
        image = candidates[0]
        if not image["topLevel"]:
            raise ValueError("这张图片位于组合对象（Form XObject）中，暂不能单独修改")
        return image

    def image_op(self, page_index: int, op: dict):
        page = self.pdf.pages[page_index]
        scan = PageScan(self.pdf, page)
        image = self._find_image(scan, op, page_index)
        kind = op["type"]
        index = image["op"]
        original = scan.instructions[index]
        full = image["ctm"]  # 图片单位方块 → 用户空间
        outer = image["outerCtm"]  # 执行该顶层指令时的 CTM（顶层图片即 full）
        if kind == "image-delete":
            replacement = []
            self.counts["image-delete"] = self.counts.get("image-delete", 0) + 1
        elif kind == "image-move":
            new_box = [float(v) for v in op.get("newBBox") or []]
            if len(new_box) != 4:
                raise ValueError("缺少图片的新位置")
            old = image["bbox"]
            sx = (new_box[2] - new_box[0]) / max(1e-6, old[2] - old[0])
            sy = (new_box[3] - new_box[1]) / max(1e-6, old[3] - old[1])
            transform = (sx, 0, 0, sy, new_box[0] - old[0] * sx, new_box[1] - old[1] * sy)
            # 顶层：CTM_draw = outer；新 CTM_draw' = outer × T，故前置 cm = outer × T × outer⁻¹
            m = mul(mul(outer, transform), inverse(outer))
            replacement = [ContentStreamInstruction([], Operator("q")), ContentStreamInstruction([round(v, 6) for v in m], Operator("cm")), original, ContentStreamInstruction([], Operator("Q"))]
            self.counts["image-move"] = self.counts.get("image-move", 0) + 1
        elif kind == "image-replace":
            stream, (pw, ph) = make_image_xobject(self.pdf, str(op.get("image") or ""))
            name = self._resource_name(page, "/XObject", stream, "DBIm")
            # 按原显示框等比放入并居中
            xw = math.hypot(full[0], full[1])
            yh = math.hypot(full[2], full[3])
            old_ratio = xw / max(1e-6, yh)
            new_ratio = pw / max(1, ph)
            if new_ratio > old_ratio:
                s = old_ratio / new_ratio
                fit = (1, 0, 0, s, 0, (1 - s) / 2)
            else:
                s = new_ratio / old_ratio
                fit = (s, 0, 0, 1, (1 - s) / 2, 0)
            # 新图 CTM 应为 fit × full；在该指令位置前置 cm M：M × outer = fit × full
            m = mul(mul(fit, full), inverse(outer))
            replacement = [ContentStreamInstruction([], Operator("q")), ContentStreamInstruction([round(v, 6) for v in m], Operator("cm")), ContentStreamInstruction([name], Operator("Do")), ContentStreamInstruction([], Operator("Q"))]
            self.counts["image-replace"] = self.counts.get("image-replace", 0) + 1
        else:
            raise ValueError(f"不支持的图片操作：{kind}")
        instructions = scan.instructions[:index] + replacement + scan.instructions[index + 1:]
        scan.instructions = instructions
        page.obj["/Contents"] = self.pdf.make_stream(pikepdf.unparse_content_stream(instructions))
        if kind in {"image-delete", "image-replace"}:
            self._drop_unused_xobjects(page)

    def _drop_unused_xobjects(self, page):
        resources = page.obj.get("/Resources")
        xobjects = resources.get("/XObject") if resources is not None else None
        if xobjects is None:
            return
        used = {str(item.operands[0]) for item in pikepdf.parse_content_stream(page) if not isinstance(item, ContentStreamInlineImage) and str(item.operator) == "Do" and item.operands}
        # 资源字典被其他页面共用时不删除
        shared = False
        if resources.is_indirect or xobjects.is_indirect:
            for other in self.pdf.pages:
                if other.obj.objgen == page.obj.objgen:
                    continue
                other_resources = other.obj.get("/Resources")
                if other_resources is None:
                    continue
                if (resources.is_indirect and other_resources.is_indirect and other_resources.objgen == resources.objgen) or (
                        xobjects.is_indirect and other_resources.get("/XObject") is not None and other_resources["/XObject"].is_indirect and other_resources["/XObject"].objgen == xobjects.objgen):
                    shared = True
                    break
        if shared:
            return
        for key in list(xobjects.keys()):
            if key not in used:
                del xobjects[key]

    def add_image(self, page_index: int, op: dict):
        page = self.pdf.pages[page_index]
        rect = [float(v) for v in op.get("rect") or []]
        if len(rect) != 4:
            raise ValueError("缺少图片位置")
        stream, _ = make_image_xobject(self.pdf, str(op.get("image") or ""))
        name = self._resource_name(page, "/XObject", stream, "DBIm")
        x1, y1, x2, y2 = min(rect[0], rect[2]), min(rect[1], rect[3]), max(rect[0], rect[2]), max(rect[1], rect[3])
        a, b, c, d = _upright(int(page.obj.get("/Rotate", 0) or 0))
        corners = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        origin = min(corners, key=lambda p: (p[0] * a + p[1] * b) + (p[0] * c + p[1] * d))
        width = abs((x2 - x1) * a) + abs((y2 - y1) * b)
        height = abs((x2 - x1) * c) + abs((y2 - y1) * d)
        cm = [a * width, b * width, c * height, d * height, origin[0], origin[1]]
        extra = [ContentStreamInstruction([], Operator("q")), ContentStreamInstruction([round(v, 4) for v in cm], Operator("cm")), ContentStreamInstruction([name], Operator("Do")), ContentStreamInstruction([], Operator("Q"))]
        scan = PageScan(self.pdf, page)
        self._append(page_index, scan, extra)
        self.counts["add-image"] = self.counts.get("add-image", 0) + 1

    # --- 元数据
    def metadata(self, op: dict):
        remove = op.get("remove", "all")
        info = self.pdf.trailer.get("/Info")
        if info is not None:
            if remove == "all":
                del self.pdf.trailer["/Info"]
            else:
                for key in remove or []:
                    key = key if str(key).startswith("/") else f"/{key}"
                    if key in info:
                        del info[key]
        if op.get("xmp", remove == "all"):
            if "/Metadata" in self.pdf.Root:
                del self.pdf.Root["/Metadata"]
            for page in self.pdf.pages:
                if "/Metadata" in page.obj:
                    del page.obj["/Metadata"]
            if "/PieceInfo" in self.pdf.Root:
                del self.pdf.Root["/PieceInfo"]
        self.counts["metadata"] = self.counts.get("metadata", 0) + 1


def _upright(rotation: int):
    """页面显示方向“正立”时，文字 x 轴、y 轴在用户空间的方向（/Rotate 为顺时针显示角度）。"""
    rotation %= 360
    return {0: (1, 0, 0, 1), 90: (0, 1, -1, 0), 180: (-1, 0, 0, -1), 270: (0, -1, 1, 0)}.get(rotation, (1, 0, 0, 1))


def _text_style(source: dict) -> dict:
    """add-text / replace-text style 的可选样式字段（缺省值即旧行为）。"""
    def flag(name):
        return bool(source.get(name)) if source.get(name) is not None else False
    opacity = source.get("opacity")
    return {
        "bold": flag("bold"), "italic": flag("italic"), "underline": flag("underline"), "strike": flag("strike"),
        "letterSpacing": max(-50.0, min(200.0, _f(source.get("letterSpacing")))) if source.get("letterSpacing") is not None else 0.0,
        "opacity": max(0.0, min(1.0, _f(opacity))) if opacity is not None else 1.0,
    }


_CJK_CLASS = "⺀-鿿가-힯豈-﫿︰-﹏＀-￯\U00020000-\U0003FFFF"
_WRAP_TOKEN = re.compile(rf"\s+|[{_CJK_CLASS}]|[^\s{_CJK_CLASS}]+")
# 不放在行首的标点（简单避头尾：允许它们挤在上一行末尾）
_NO_LINE_START = set("，。、；：？！）》」』】〕〉”’…—·,.;:!?)]}%")


def _wrap_text(text: str, width: float, measure) -> list[str]:
    """按宽度自动折行：中日韩文字逐字、西文按词；一个词比整行还宽时逐字拆开。"""
    if not text:
        return [""]
    lines: list[str] = []
    current = ""
    after_wrap = False

    def push():
        nonlocal current, after_wrap
        lines.append(current.rstrip())
        current = ""
        after_wrap = True

    for token in _WRAP_TOKEN.findall(text):
        if token.isspace():
            if not current and after_wrap:
                continue  # 折行后的行首空格丢掉
            current += token
            continue
        candidate = current + token
        if measure(candidate) <= width + 1e-6 or (len(token) == 1 and token in _NO_LINE_START and current):
            current = candidate
            continue
        if measure(token) > width + 1e-6:
            for ch in token:
                if current.strip() and measure(current + ch) > width + 1e-6 and ch not in _NO_LINE_START:
                    push()
                current += ch
            continue
        if current.strip():
            push()
        current = token if not current.strip() else current + token
    lines.append(current.rstrip())
    return lines


def _decode_data_url(data: str) -> bytes:
    if "," in data and data.startswith("data:"):
        data = data.split(",", 1)[1]
    return base64.b64decode(data)


def make_image_xobject(pdf, data_url: str):
    from PIL import Image

    raw = _decode_data_url(data_url)
    image = Image.open(BytesIO(raw))
    image.load()
    if image.format == "JPEG" and image.mode in {"RGB", "L"}:
        stream = pikepdf.Stream(pdf, raw)
        stream["/Filter"] = Name.DCTDecode
        color = Name.DeviceRGB if image.mode == "RGB" else Name.DeviceGray
        smask = None
    else:
        if image.mode in {"P", "LA", "RGBA", "PA"} or "transparency" in image.info:
            image = image.convert("RGBA")
        elif image.mode not in {"RGB", "L"}:
            image = image.convert("RGB")
        smask = None
        if image.mode == "RGBA":
            alpha = image.getchannel("A")
            if alpha.getextrema() != (255, 255):
                smask = pikepdf.Stream(pdf, zlib.compress(alpha.tobytes()))
                smask.update({"/Type": Name.XObject, "/Subtype": Name.Image, "/Width": image.width, "/Height": image.height, "/ColorSpace": Name.DeviceGray, "/BitsPerComponent": 8, "/Filter": Name.FlateDecode})
            image = image.convert("RGB")
        color = Name.DeviceRGB if image.mode == "RGB" else Name.DeviceGray
        stream = pikepdf.Stream(pdf, zlib.compress(image.tobytes()))
        stream["/Filter"] = Name.FlateDecode
    stream.update({"/Type": Name.XObject, "/Subtype": Name.Image, "/Width": image.width, "/Height": image.height, "/ColorSpace": color, "/BitsPerComponent": 8})
    if smask is not None:
        stream["/SMask"] = pdf.make_indirect(smask)
    return pdf.make_indirect(stream), (image.width, image.height)


# ---------------------------------------------------------------- 入口

def _open(source: Path, password: str | None):
    try:
        return pikepdf.open(source, password=password or "")
    except pikepdf.PasswordError:
        raise ValueError("PDF 密码不正确" if password else "PDF 已加密，请输入密码") from None


def read_metadata(pdf) -> dict:
    info = {}
    docinfo = pdf.trailer.get("/Info")
    if docinfo is not None:
        for key, value in docinfo.items():
            try:
                info[str(key)] = str(value)
            except Exception:
                info[str(key)] = repr(value)
    xmp: dict[str, str] = {}
    has_xmp = "/Metadata" in pdf.Root
    if has_xmp:
        try:
            meta = pdf.open_metadata()
            for key in meta:
                try:
                    value = meta[key]
                    xmp[str(key)] = ", ".join(map(str, value)) if isinstance(value, (list, set)) else str(value)
                except Exception:
                    continue
        except Exception:
            pass
    return {"info": info, "hasXmp": has_xmp, "xmp": xmp, "pageMetadata": sum(1 for page in pdf.pages if "/Metadata" in page.obj)}


def inspect_page(source: Path, page_index: int, password: str | None) -> dict:
    with _open(source, password) as pdf:
        if page_index < 0 or page_index >= len(pdf.pages):
            raise ValueError(f"页码无效：{page_index + 1}")
        page = pdf.pages[page_index]
        scan = PageScan(pdf, page)
        lines = group_lines(scan.glyphs)
        images = [{"id": i, "bbox": [round(v, 2) for v in image["bbox"]], "pixels": image["pixels"], "kind": image["kind"],
                   "editable": image["topLevel"], "reason": "" if image["topLevel"] else "图片位于组合对象（Form XObject）中"} for i, image in enumerate(scan.images)]
        return {"page": page_index, "pages": len(pdf.pages), "lines": [line.to_json(i) for i, line in enumerate(lines)], "images": images, "metadata": read_metadata(pdf), "encrypted": pdf.is_encrypted}


def apply_edits(spec: dict, source: Path, destination: Path, password: str | None) -> dict:
    ops = spec.get("ops") or []
    all_text = "".join(str(op.get("newText") or "") + str(op.get("text") or "") for op in ops)
    with _open(source, password) as pdf:
        editor = Editor(pdf, all_text)
        for number, op in enumerate(ops, 1):
            kind = op.get("type")
            page_index = int(op.get("page", 0))
            if kind != "metadata" and (page_index < 0 or page_index >= len(pdf.pages)):
                raise ValueError(f"第 {number} 项操作的页码无效")
            if kind == "replace-text":
                editor.replace_text(page_index, op)
            elif kind == "add-text":
                editor.add_text(page_index, op)
            elif kind == "add-image":
                editor.add_image(page_index, op)
            elif kind == "add-shape":
                editor.add_shape(page_index, op)
            elif kind in {"image-delete", "image-move", "image-replace"}:
                editor.image_op(page_index, op)
            elif kind == "metadata":
                editor.metadata(op)
            else:
                raise ValueError(f"不支持的编辑操作：{kind}")
        destination.parent.mkdir(parents=True, exist_ok=True)
        options: dict[str, object] = {}
        if pdf.is_encrypted and password:
            options["encryption"] = pikepdf.Encryption(owner=password, user=password, R=6)
        pdf.save(destination, **options)
    return {"ops": len(ops), "byType": editor.counts, "noticePairs": editor.notices}
