"""把文本类与内置回退格式渲染为 HTML，交给 WebView2 PrintToPdf 打印（v0.7 P0-3）。

- Markdown：markdown-it-py（MIT），支持标题、列表、表格、代码块、删除线、本地图片。
- TXT：保留换行与空白，自动折行。
- DOCX（简易版式）：mammoth（BSD-2），保留标题、段落、粗斜体、列表、表格、图片。
- XLSX / CSV（简易表格）：openpyxl / csv → HTML 表格，保留合并单元格。
HTML 源文件本身不经过这里：由 Rust 直接打开原文件打印（相对路径资源可正常加载）。
"""
from __future__ import annotations

import base64
import csv
import html
import io
from pathlib import Path

BASE_CSS = """
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Segoe UI", "Microsoft YaHei", "微软雅黑", "PingFang SC", "SimSun", sans-serif; font-size: 11pt; line-height: 1.6; color: #1f2937; margin: 0; word-wrap: break-word; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 0.5em; page-break-after: avoid; break-after: avoid; }
h1 { font-size: 20pt; border-bottom: 1px solid #d1d5db; padding-bottom: 0.2em; }
h2 { font-size: 16pt; } h3 { font-size: 13.5pt; } h4, h5, h6 { font-size: 11.5pt; }
p, ul, ol, blockquote, pre, table { margin: 0 0 0.8em; }
img { max-width: 100%; height: auto; }
blockquote { border-left: 3px solid #d1d5db; color: #4b5563; padding: 0.1em 0 0.1em 1em; margin-left: 0; }
code { font-family: "Cascadia Mono", Consolas, "Microsoft YaHei", monospace; font-size: 0.92em; background: #f3f4f6; padding: 0.05em 0.3em; border-radius: 3px; }
pre { background: #f3f4f6; padding: 0.8em 1em; border-radius: 4px; white-space: pre-wrap; word-break: break-all; page-break-inside: avoid; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; max-width: 100%; }
th, td { border: 1px solid #9ca3af; padding: 0.25em 0.5em; vertical-align: top; text-align: left; }
th { background: #f3f4f6; }
tr { page-break-inside: avoid; break-inside: avoid; }
hr { border: 0; border-top: 1px solid #d1d5db; }
"""

SHEET_CSS = """
body { font-size: 9pt; line-height: 1.35; }
table { width: auto; margin-bottom: 1.2em; }
th, td { white-space: pre-wrap; }
td.num { text-align: right; }
h2.sheet { font-size: 12pt; margin: 0 0 0.5em; border: 0; }
section.sheet + section.sheet { page-break-before: always; break-before: page; }
caption { caption-side: bottom; text-align: left; color: #6b7280; font-size: 8pt; padding-top: 0.3em; }
"""

MAX_SHEET_CELLS = 200_000


def _document(title: str, body: str, base: Path | None = None, extra_css: str = "") -> str:
    base_tag = f'<base href="{html.escape(base.as_uri().rstrip("/") + "/")}">' if base else ""
    return (
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
        # 禁止任何脚本与外部网络资源：只允许本地文件与内嵌数据
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src file: data:; style-src 'unsafe-inline' file:; font-src file: data:\">"
        f"{base_tag}<title>{html.escape(title)}</title><style>{BASE_CSS}{extra_css}</style></head><body>{body}</body></html>"
    )


def markdown_to_html(source: Path) -> str:
    from markdown_it import MarkdownIt

    text = source.read_text(encoding="utf-8-sig", errors="replace")
    renderer = MarkdownIt("commonmark", {"html": False, "linkify": False, "typographer": False}).enable(["table", "strikethrough"])
    return _document(source.stem, renderer.render(text), base=source.parent.resolve())


def text_to_html(source: Path) -> str:
    text = source.read_text(encoding="utf-8-sig", errors="replace").expandtabs(4)
    body = f'<pre style="background:none;padding:0;font-family:inherit;font-size:10.5pt;line-height:1.55;white-space:pre-wrap;word-break:break-word">{html.escape(text)}</pre>'
    return _document(source.stem, body)


def docx_to_html(source: Path) -> tuple[str, list[str]]:
    import mammoth

    def image_to_data(image):
        with image.open() as stream:
            encoded = base64.b64encode(stream.read()).decode("ascii")
        return {"src": f"data:{image.content_type};base64,{encoded}"}

    with source.open("rb") as stream:
        result = mammoth.convert_to_html(stream, convert_image=mammoth.images.img_element(image_to_data))
    warnings = sorted({message.message for message in result.messages if message.type == "warning"})[:20]
    return _document(source.stem, result.value), warnings


def _format_cell(cell) -> tuple[str, bool]:
    value = cell.value
    if value is None:
        return "", False
    if isinstance(value, bool):
        return ("TRUE" if value else "FALSE"), False
    if isinstance(value, (int, float)):
        number_format = getattr(cell, "number_format", "General") or "General"
        if "%" in number_format:
            return f"{value * 100:.{max(0, number_format.count('0') - 1)}f}%", True
        if isinstance(value, float):
            text = f"{value:.10g}"
        else:
            text = str(value)
        return text, True
    if hasattr(value, "strftime"):
        has_time = getattr(value, "hour", 0) or getattr(value, "minute", 0)
        return value.strftime("%Y-%m-%d %H:%M" if has_time else "%Y-%m-%d"), False
    return str(value), False


def xlsx_to_html(source: Path) -> tuple[str, list[str], bool]:
    """返回 (html, 说明, 是否建议横向)。公式取 Excel 上次保存的计算结果；没有缓存结果时显示公式本身。"""
    from openpyxl import load_workbook

    values_book = load_workbook(source, data_only=True, read_only=False)
    formula_book = load_workbook(source, data_only=False, read_only=False)
    notes: list[str] = []
    sections: list[str] = []
    widest = 0
    total_cells = 0
    try:
        for sheet in values_book.worksheets:
            if sheet.sheet_state != "visible":
                continue
            formula_sheet = formula_book[sheet.title]
            max_row, max_col = sheet.max_row, sheet.max_column
            if max_row == 1 and max_col == 1 and sheet.cell(1, 1).value is None:
                continue
            if total_cells + max_row * max_col > MAX_SHEET_CELLS:
                notes.append(f"工作表“{sheet.title}”及之后内容超过 {MAX_SHEET_CELLS} 个单元格，已省略")
                break
            total_cells += max_row * max_col
            widest = max(widest, max_col)
            covered: set[tuple[int, int]] = set()
            spans: dict[tuple[int, int], tuple[int, int]] = {}
            for merged in sheet.merged_cells.ranges:
                spans[(merged.min_row, merged.min_col)] = (merged.max_row - merged.min_row + 1, merged.max_col - merged.min_col + 1)
                for row in range(merged.min_row, merged.max_row + 1):
                    for column in range(merged.min_col, merged.max_col + 1):
                        if (row, column) != (merged.min_row, merged.min_col):
                            covered.add((row, column))
            uncached = 0
            rows_html: list[str] = []
            for row in range(1, max_row + 1):
                cells = []
                for column in range(1, max_col + 1):
                    if (row, column) in covered:
                        continue
                    cell = sheet.cell(row, column)
                    text, numeric = _format_cell(cell)
                    if cell.value is None:
                        raw = formula_sheet.cell(row, column).value
                        if isinstance(raw, str) and raw.startswith("="):
                            text, numeric = raw, False
                            uncached += 1
                    attributes = ""
                    if (row, column) in spans:
                        row_span, col_span = spans[(row, column)]
                        attributes += f' rowspan="{row_span}"' if row_span > 1 else ""
                        attributes += f' colspan="{col_span}"' if col_span > 1 else ""
                    if numeric:
                        attributes += ' class="num"'
                    style = []
                    if cell.font is not None and cell.font.b:
                        style.append("font-weight:600")
                    fill = getattr(cell.fill, "fgColor", None)
                    if cell.fill is not None and cell.fill.fill_type == "solid" and fill is not None and isinstance(fill.rgb, str) and len(fill.rgb) == 8 and fill.rgb not in {"00000000", "FFFFFFFF"}:
                        style.append(f"background:#{fill.rgb[2:]}")
                    if style:
                        attributes += f' style="{";".join(style)}"'
                    cells.append(f"<td{attributes}>{html.escape(text)}</td>")
                rows_html.append("<tr>" + "".join(cells) + "</tr>")
            caption = f"<caption>{uncached} 个公式没有已保存的计算结果，显示为公式文本</caption>" if uncached else ""
            if uncached:
                notes.append(f"工作表“{sheet.title}”有 {uncached} 个公式没有已保存的计算结果，显示为公式文本")
            sections.append(f'<section class="sheet"><h2 class="sheet">{html.escape(sheet.title)}</h2><table>{caption}{"".join(rows_html)}</table></section>')
            if getattr(sheet, "_charts", None):
                notes.append(f"工作表“{sheet.title}”中的图表未保留")
    finally:
        values_book.close()
        formula_book.close()
    if not sections:
        sections.append("<p>（工作簿没有可见内容）</p>")
    return _document(source.stem, "".join(sections), extra_css=SHEET_CSS), notes, widest > 8


def _read_csv_text(source: Path) -> str:
    raw = source.read_bytes()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def csv_to_html(source: Path) -> tuple[str, list[str], bool]:
    text = _read_csv_text(source)
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    notes: list[str] = []
    widest = max((len(row) for row in rows), default=0)
    if rows and len(rows) * max(1, widest) > MAX_SHEET_CELLS:
        keep = max(1, MAX_SHEET_CELLS // max(1, widest))
        notes.append(f"CSV 超过 {MAX_SHEET_CELLS} 个单元格，只输出前 {keep} 行")
        rows = rows[:keep]
    body = []
    for index, row in enumerate(rows):
        tag = "th" if index == 0 else "td"
        cells = []
        for value in row:
            numeric = tag == "td" and _looks_numeric(value)
            cells.append(f'<{tag}{" class=\"num\"" if numeric else ""}>{html.escape(value)}</{tag}>')
        body.append("<tr>" + "".join(cells) + "</tr>")
    table = f'<section class="sheet"><h2 class="sheet">{html.escape(source.name)}</h2><table>{"".join(body)}</table></section>'
    return _document(source.stem, table, extra_css=SHEET_CSS), notes, widest > 8


def _looks_numeric(value: str) -> bool:
    try:
        float(value.replace(",", ""))
        return True
    except ValueError:
        return False
