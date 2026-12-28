"""生成 DocBox 测试用的合成样本（不含真实文档；随机种子固定，结果可重复）。

用法：python tools/make-test-samples.py [输出目录]，默认 test-samples/。
需要 Windows 自带的黑体、Arial、Times New Roman。
"""
import csv
import json
import random
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pypdf import PdfReader, PdfWriter
from reportlab.lib import colors
from reportlab.lib.enums import TA_JUSTIFY
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, Frame, Image as RLImage, PageBreak, PageTemplate,
                                Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle)

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "test-samples"
OUT.mkdir(parents=True, exist_ok=True)
FONTS = Path(r"C:\Windows\Fonts")
pdfmetrics.registerFont(TTFont("SimHei", str(FONTS / "simhei.ttf")))
pdfmetrics.registerFont(TTFont("Arial", str(FONTS / "arial.ttf")))
pdfmetrics.registerFont(TTFont("Times", str(FONTS / "times.ttf")))
random.seed(20261107)

CN_SENTENCES = [
    "纸间文档盒是一款离线优先的桌面文档工具，所有转换都在本机完成。",
    "本段用于测试中文段落的换行、标点挤压以及复制后文字是否完整。",
    "施工组织设计应包括工程概况、施工部署、进度计划和质量保证措施。",
    "可搜索 PDF 需要保证在阅读器中搜索“文档盒”时能够命中并高亮。",
    "表格中的数字 12,345.67 与日期 2026年11月7日 应原样保留。",
    "混排测试：DocBox 支持 PDF、Word、Excel 与 PowerPoint 之间的转换。",
]
EN_SENTENCES = [
    "DocBox is an offline-first desktop document toolkit that keeps every file on the local machine.",
    "This paragraph checks line wrapping, hyphenation-free justification and copy-paste fidelity.",
    "The quick brown fox jumps over the lazy dog while the compressor keeps the text crisp.",
    "Searchable output must let a reader find the word 'baseline' and highlight it correctly.",
    "Numbers such as 3.14159, 2,048 and dates like 7 November 2026 should survive conversion.",
]


def para(lang: str, n: int) -> str:
    pool = CN_SENTENCES if lang == "cn" else EN_SENTENCES
    return ("" if lang == "cn" else " ").join(random.choice(pool) for _ in range(n))


def styles(font: str):
    body = ParagraphStyle("body", fontName=font, fontSize=10.5, leading=16, alignment=TA_JUSTIFY, spaceAfter=6, wordWrap="CJK" if font == "SimHei" else None)
    h1 = ParagraphStyle("h1", fontName=font, fontSize=20, leading=26, spaceAfter=10)
    h2 = ParagraphStyle("h2", fontName=font, fontSize=14, leading=20, spaceBefore=8, spaceAfter=6)
    return body, h1, h2


def photo(w: int, h: int, seed: int) -> Image.Image:
    rnd = random.Random(seed)
    img = Image.new("RGB", (w, h))
    px = img.load()
    a, b, c = rnd.random(), rnd.random(), rnd.random()
    for y in range(h):
        for x in range(w):
            px[x, y] = (int(255 * (x / w) * a + rnd.randint(0, 40)) % 256,
                        int(255 * (y / h) * b + rnd.randint(0, 40)) % 256,
                        int(200 * c + rnd.randint(0, 55)) % 256)
    d = ImageDraw.Draw(img)
    for _ in range(12):
        x0, y0 = rnd.randint(0, w), rnd.randint(0, h)
        r = rnd.randint(20, w // 5)
        d.ellipse((x0 - r, y0 - r, x0 + r, y0 + r), fill=tuple(rnd.randint(0, 255) for _ in range(3)))
    return img.filter(ImageFilter.GaussianBlur(1.2))


def rl_image(img: Image.Image, width_mm: float) -> RLImage:
    buf = BytesIO()
    img.save(buf, "PNG")
    buf.seek(0)
    return RLImage(buf, width=width_mm * mm, height=width_mm * mm * img.height / img.width)


def single_column(name: str, lang: str, pages: int):
    font = "SimHei" if lang == "cn" else "Times"
    body, h1, h2 = styles(font)
    story = [Paragraph("合成样本：中文单栏文档" if lang == "cn" else "Synthetic sample: English single column", h1)]
    for i in range(pages * 3):
        story.append(Paragraph((f"第 {i + 1} 节 测试标题" if lang == "cn" else f"Section {i + 1}: Test heading"), h2))
        story.append(Paragraph(para(lang, 6), body))
        story.append(Paragraph(para(lang, 5), body))
    SimpleDocTemplate(str(OUT / name), pagesize=A4, title=name).build(story)


def multi_column(name: str):
    doc = BaseDocTemplate(str(OUT / name), pagesize=A4, title=name)
    gap, margin = 8 * mm, 18 * mm
    col = (A4[0] - 2 * margin - gap) / 2
    frames = [Frame(margin, margin, col, A4[1] - 2 * margin, id="c1"), Frame(margin + col + gap, margin, col, A4[1] - 2 * margin, id="c2")]
    doc.addPageTemplates([PageTemplate(id="two", frames=frames)])
    body, h1, h2 = styles("SimHei")
    story = [Paragraph("合成样本：双栏中英混排", h2)]
    for i in range(14):
        story.append(Paragraph(f"栏目 {i + 1}", h2))
        story.append(Paragraph(para("cn", 4), body))
        story.append(Paragraph(para("en", 2), ParagraphStyle("en", parent=body, fontName="Times")))
    doc.build(story)


def tables(name: str):
    body, h1, h2 = styles("SimHei")
    head = ["序号", "项目名称", "单位", "数量", "单价（元）", "合价（元）"]
    rows = [head] + [[str(i), f"分部分项工程 {i}", random.choice(["m³", "m²", "t", "项"]), f"{random.uniform(1, 999):.2f}", f"{random.uniform(10, 5000):,.2f}", f"{random.uniform(100, 99999):,.2f}"] for i in range(1, 26)]
    bordered = Table(rows, repeatRows=1)
    bordered.setStyle(TableStyle([("FONT", (0, 0), (-1, -1), "SimHei", 9), ("GRID", (0, 0), (-1, -1), 0.5, colors.black), ("BACKGROUND", (0, 0), (-1, 0), colors.lightgrey), ("SPAN", (1, 25), (2, 25))]))
    borderless = Table([["Name", "Qty", "Price"]] + [[f"Item {i}", str(i * 3), f"{i * 1.5:.2f}"] for i in range(1, 12)])
    borderless.setStyle(TableStyle([("FONT", (0, 0), (-1, -1), "Arial", 9), ("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.black)]))
    story = [Paragraph("合成样本：有框表格（含合并单元格、跨页表头）", h2), bordered, Spacer(1, 12),
             Paragraph("无框表格 / borderless table", h2), borderless, PageBreak(),
             Paragraph("同页多表", h2), bordered, Spacer(1, 8), borderless]
    SimpleDocTemplate(str(OUT / name), pagesize=A4, title=name).build(story)


def with_images(name: str):
    body, h1, h2 = styles("SimHei")
    story = [Paragraph("合成样本：图文混排（大尺寸图片，用于压缩测试）", h2)]
    for i in range(6):
        story.append(Paragraph(para("cn", 3), body))
        story.append(rl_image(photo(1800, 1200, i), 150))
        story.append(Paragraph(f"图 {i + 1}  合成图片说明文字", body))
    SimpleDocTemplate(str(OUT / name), pagesize=A4, title=name).build(story)


def render_text_page(lines: list[str], dpi: int = 200, cn: bool = True) -> Image.Image:
    w, h = int(8.27 * dpi), int(11.69 * dpi)
    img = Image.new("L", (w, h), 250)
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(str(FONTS / ("simhei.ttf" if cn else "times.ttf")), int(dpi * 0.16))
    big = ImageFont.truetype(str(FONTS / ("simhei.ttf" if cn else "times.ttf")), int(dpi * 0.26))
    y = int(dpi * 0.9)
    d.text((int(dpi * 0.9), y), lines[0], fill=20, font=big)
    y += int(dpi * 0.55)
    for line in lines[1:]:
        d.text((int(dpi * 0.9), y), line, fill=random.randint(15, 60), font=font)
        y += int(dpi * 0.3)
    img = img.rotate(random.uniform(-1.6, 1.6), resample=Image.BICUBIC, expand=False, fillcolor=245)
    px = img.load()
    rnd = random.Random(len(lines))
    for _ in range(w * h // 180):
        x, yy = rnd.randrange(w), rnd.randrange(h)
        px[x, yy] = rnd.randint(0, 120)
    return img.filter(ImageFilter.GaussianBlur(0.6))


def wrap(text: str, width: int) -> list[str]:
    return [text[i:i + width] for i in range(0, len(text), width)]


def scan_pdf(name: str, cn: bool, pages: int):
    imgs = []
    for p in range(pages):
        if cn:
            lines = [f"扫描件测试 第 {p + 1} 页"] + wrap(para("cn", 10), 32)[:22]
        else:
            words = para("en", 8).split()
            lines, cur = [f"Scanned sample page {p + 1}"], ""
            for wd in words:
                if len(cur) + len(wd) > 62:
                    lines.append(cur)
                    cur = ""
                cur += wd + " "
            lines.append(cur)
        imgs.append(render_text_page(lines, cn=cn).convert("RGB"))
    imgs[0].save(OUT / name, "PDF", resolution=200, save_all=True, append_images=imgs[1:], quality=82)


def encrypted(name: str, src: str, password: str):
    reader = PdfReader(OUT / src)
    writer = PdfWriter(clone_from=reader)
    writer.encrypt(user_password=password, owner_password=password + "-owner", algorithm="AES-256")
    with (OUT / name).open("wb") as f:
        writer.write(f)


def large(name: str, pages: int):
    body, h1, h2 = styles("SimHei")
    story = []
    img = rl_image(photo(900, 600, 99), 110)
    for p in range(pages):
        story.append(Paragraph(f"大文件测试 第 {p + 1} 页 / Page {p + 1}", h2))
        story.append(Paragraph(para("cn", 8), body))
        story.append(Paragraph(para("en", 4), ParagraphStyle("en", parent=body, fontName="Times")))
        if p % 10 == 0:
            story.append(img)
        story.append(PageBreak())
    SimpleDocTemplate(str(OUT / name), pagesize=A4, title=name).build(story)


def office_like():
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    wb = Workbook()
    ws = wb.active
    ws.title = "工程量清单"
    ws.merge_cells("A1:F1")
    ws["A1"] = "合成样本：工程量清单（含合并单元格）"
    ws["A1"].font = Font(size=14, bold=True)
    ws["A1"].alignment = Alignment(horizontal="center")
    ws.append(["序号", "项目", "单位", "数量", "单价", "合价"])
    thin = Side(style="thin")
    for i in range(1, 41):
        q, pr = round(random.uniform(1, 500), 2), round(random.uniform(10, 900), 2)
        ws.append([i, f"分项 {i}", "m³", q, pr, f"=D{i + 2}*E{i + 2}"])
    ws.merge_cells("A43:E43")
    ws["A43"] = "合计"
    ws["F43"] = "=SUM(F3:F42)"
    for row in ws.iter_rows(min_row=2, max_row=43, max_col=6):
        for c in row:
            c.border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for c in ws[2]:
        c.fill = PatternFill("solid", fgColor="DDDDDD")
    ws.column_dimensions["B"].width = 18
    ws2 = wb.create_sheet("English")
    ws2.append(["Region", "Q1", "Q2", "Q3", "Q4"])
    for r in ["North", "South", "East", "West"]:
        ws2.append([r] + [random.randint(100, 999) for _ in range(4)])
    ws2.merge_cells("A7:B8")
    ws2["A7"] = "Merged block"
    wb.save(OUT / "workbook_merged.xlsx")

    with (OUT / "data_utf8bom.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["日期", "名称", "数量", "金额", "备注"])
        for i in range(60):
            w.writerow([f"2026-11-{(i % 28) + 1:02d}", f"物料{i}", i * 2, f"{i * 13.37:.2f}", "含逗号, 和\"引号\"" if i % 9 == 0 else ""])

    photo(600, 400, 7).save(OUT / "md_image.png")
    (OUT / "notes.md").write_text(
        "# 合成样本 Markdown\n\n## 列表\n\n- 第一项\n- 第二项 **粗体** *斜体*\n  - 嵌套项\n\n1. 有序一\n2. 有序二\n\n"
        "## 表格\n\n| 名称 | 数量 | 说明 |\n| --- | ---: | --- |\n| 文档盒 | 1 | 中文 |\n| DocBox | 2 | English |\n\n"
        "## 代码块\n\n```python\ndef hello():\n    print(\"你好，DocBox\")\n```\n\n## 本地图片\n\n![合成图片](md_image.png)\n\n"
        + "\n\n".join(para("cn", 4) for _ in range(6)) + "\n", encoding="utf-8")
    (OUT / "page.html").write_text(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>合成样本 HTML</title>"
        "<style>body{font-family:'Microsoft YaHei',sans-serif;margin:2em}table{border-collapse:collapse}td,th{border:1px solid #333;padding:4px 8px}"
        ".cols{columns:2}</style></head><body><h1>合成样本 HTML 页面</h1><p>" + para("cn", 4) + "</p>"
        "<h2>表格</h2><table><tr><th>项目</th><th>数量</th></tr>" + "".join(f"<tr><td>项目{i}</td><td>{i * 7}</td></tr>" for i in range(1, 15)) + "</table>"
        "<h2>双栏</h2><div class=\"cols\"><p>" + "</p><p>".join(para("cn", 3) for _ in range(6)) + "</p></div>"
        "<h2>图片</h2><img src=\"md_image.png\" width=\"300\" alt=\"合成图片\"><p lang=\"en\">" + para("en", 3) + "</p></body></html>",
        encoding="utf-8")
    (OUT / "plain.txt").write_text("\n".join(para("cn", 3) + "\n" + para("en", 2) for _ in range(40)), encoding="utf-8")


def main():
    single_column("cn_single_column.pdf", "cn", 4)
    single_column("en_single_column.pdf", "en", 4)
    multi_column("cn_en_two_column.pdf")
    tables("tables_bordered_borderless.pdf")
    with_images("images_large_photos.pdf")
    scan_pdf("scan_cn_3p.pdf", True, 3)
    scan_pdf("scan_en_2p.pdf", False, 2)
    encrypted("encrypted_aes256.pdf", "cn_single_column.pdf", "DocBox-Test-2026")
    (OUT / "passwords.txt").write_text("# 合成样本密码（仅测试用）\nencrypted_aes256.pdf\tDocBox-Test-2026\n", encoding="utf-8")
    large("large_220_pages.pdf", 220)
    office_like()
    manifest = []
    for f in sorted(OUT.iterdir()):
        if f.is_file():
            item = {"file": f.name, "bytes": f.stat().st_size, "synthetic": True}
            if f.suffix == ".pdf":
                r = PdfReader(f)
                item["encrypted"] = r.is_encrypted
                if r.is_encrypted:
                    r.decrypt("DocBox-Test-2026")
                item["pages"] = len(r.pages)
            manifest.append(item)
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
