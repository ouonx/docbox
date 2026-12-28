"""v0.7.4 编辑后端测试：edit-fonts / add-text 新样式 / replace-text style+dx/dy / add-shape / inspect 新字段 / 旧行为回归。

用法：python tools/test-pdf-edit.py [输出目录]
- 先运行 tools/make-test-samples.py 生成样本；样本在别处时用环境变量 DOCBOX_SAMPLES 指定；
- 全部通过 converter.py 子命令（edit-apply / edit-inspect / edit-fonts）跑，和应用里调用方式一致；
- 读回文字用 pdfplumber，渲染 PNG 用 pypdfium2（只是测试工具，不打包进转换器）；
- 回归：同样的旧式操作清单分别用旧版 converter.py（环境变量 DOCBOX_BASELINE 指定，不设置则跳过）与本版跑，比较每页内容流与字体子集是否逐字节一致。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NEW = ROOT / "src-tauri" / "scripts" / "converter.py"
# 回归对比用的旧版 converter.py；不设置就跳过这一组。
OLD = Path(os.environ["DOCBOX_BASELINE"]) if os.environ.get("DOCBOX_BASELINE") else None
SYN = Path(os.environ.get("DOCBOX_SAMPLES") or ROOT / "test-samples")
WORK = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.mkdtemp(prefix="docbox-edit-"))
OUT = WORK / "backend-test"
SHOTS = WORK / "backend-shots"
PASSWORD = "DocBox-Test-2026"

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = ""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f"  — {detail}" if detail else ""))


def run(converter: Path, args: list[str]) -> dict:
    proc = subprocess.run([sys.executable, str(converter), *args], capture_output=True, text=True, encoding="utf-8")
    if proc.returncode != 0:
        return {"ok": False, "error": proc.stderr.strip()[-600:]}
    return json.loads(proc.stdout.strip().splitlines()[-1])


def apply(ops: list, source: Path, name: str, password: str | None = None, converter: Path = NEW) -> tuple[dict, Path]:
    OUT.mkdir(parents=True, exist_ok=True)
    spec = OUT / f"{name}.json"
    spec.write_text(json.dumps({"ops": ops}, ensure_ascii=False), encoding="utf-8")
    dest = OUT / f"{name}.pdf"
    args = ["edit-apply", "--spec", str(spec), "--source", str(source), "--destination", str(dest)]
    if password:
        args.append(f"--password={password}")
    return run(converter, args), dest


def inspect(source: Path, page: int = 0, password: str | None = None) -> dict:
    args = ["edit-inspect", "--source", str(source), "--page", str(page)]
    if password:
        args.append(f"--password={password}")
    return run(NEW, args)


def text_of(path: Path, page: int = 0, password: str | None = None) -> str:
    import pdfplumber

    with pdfplumber.open(str(path), password=password or "") as pdf:
        return pdf.pages[page].extract_text() or ""


def chars_of(path: Path, page: int = 0, password: str | None = None) -> list[dict]:
    import pdfplumber

    with pdfplumber.open(str(path), password=password or "") as pdf:
        return list(pdf.pages[page].chars)


def render(path: Path, name: str, page: int = 0, password: str | None = None, scale: float = 2.0, crop=None):
    import pypdfium2 as pdfium

    SHOTS.mkdir(parents=True, exist_ok=True)
    pdf = pdfium.PdfDocument(str(path), password=password)
    image = pdf[page].render(scale=scale).to_pil()
    if crop:
        image = image.crop(crop)
    target = SHOTS / f"{name}.png"
    image.save(target)
    pdf.close()
    return target


def contents(path: Path, password: str | None = None) -> list[bytes]:
    import pikepdf

    with pikepdf.open(path, password=password or "") as pdf:
        return [page.obj.Contents.read_bytes() if isinstance(page.obj.Contents, pikepdf.Stream) else b"".join(s.read_bytes() for s in page.obj.Contents) for page in pdf.pages]


def font_streams(path: Path) -> list[bytes]:
    """嵌入字体子集的指纹：逐表原始字节，head 表去掉修改时间与校验调整值（fontTools 保存时写入当前时间，旧版本身每次也不同）。"""
    from io import BytesIO

    import pikepdf
    from fontTools.ttLib import TTFont

    out = []
    with pikepdf.open(path) as pdf:
        for obj in pdf.objects:
            if isinstance(obj, pikepdf.Dictionary) and obj.get("/Type") == "/FontDescriptor" and "/FontFile2" in obj:
                font = TTFont(BytesIO(obj.FontFile2.read_bytes()), lazy=True)
                parts = []
                for tag in sorted(font.reader.keys()):
                    data = bytearray(font.reader[tag])
                    if tag == "head":
                        data[8:12] = bytes(4)
                        data[28:36] = bytes(8)
                    parts.append(tag.encode() + bytes(data))
                out.append(b"|".join(parts))
    return sorted(out)


def blank_pdf(path: Path, rotate: int = 0, pages: int = 1):
    import pikepdf

    pdf = pikepdf.new()
    for _ in range(pages):
        pdf.add_blank_page(page_size=(595, 842))
    if rotate:
        for page in pdf.pages:
            page.obj["/Rotate"] = rotate
    pdf.save(path)


def rotated_copy(source: Path, path: Path, rotate: int):
    import pikepdf

    with pikepdf.open(source) as pdf:
        for page in pdf.pages:
            page.obj["/Rotate"] = rotate
        pdf.save(path)


def line_by_text(info: dict, needle: str) -> dict:
    return next(line for line in info["lines"] if needle in line["text"])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    SHOTS.mkdir(parents=True, exist_ok=True)

    # ---------------------------------------------------------------- edit-fonts
    cache = Path(os.environ.get("TEMP") or tempfile.gettempdir()) / "docbox-fonts-cache.json"
    if cache.exists():
        cache.unlink()
    started = time.perf_counter()
    cold = run(NEW, ["edit-fonts"])
    cold_wall = time.perf_counter() - started
    started = time.perf_counter()
    warm = run(NEW, ["edit-fonts"])
    warm_wall = time.perf_counter() - started
    families = cold.get("families") or []
    check("edit-fonts 冷启动", bool(families) and cold.get("cached") is False,
          f"{len(families)} 个家族，扫描 {cold.get('elapsedMs')} ms，进程总耗时 {cold_wall:.2f} s")
    check("edit-fonts 热缓存", warm.get("cached") is True and warm.get("families") == families,
          f"读缓存 {warm.get('elapsedMs')} ms，进程总耗时 {warm_wall:.2f} s")
    yahei = next((f for f in families if f["key"] == "fam:Microsoft YaHei"), None)
    check("edit-fonts 微软雅黑有中文名与粗体字面", bool(yahei) and yahei["label"] == "微软雅黑" and "bold" in yahei["faces"] and yahei["cjk"], json.dumps(yahei, ensure_ascii=False))
    first_non_cjk = next((i for i, f in enumerate(families) if not f["cjk"]), len(families))
    check("edit-fonts 中文字体排在前面", all(f["cjk"] for f in families[:first_non_cjk]) and not any(f["cjk"] for f in families[first_non_cjk:]),
          f"前 6 个：{[f['label'] for f in families[:6]]}")
    check("edit-fonts 排除 CFF / 图标字体", not any(f["key"] in ("fam:David CLM", "fam:Segoe MDL2 Assets", "fam:Segoe UI Emoji", "fam:Wingdings") for f in families))

    # ---------------------------------------------------------------- add-text 新样式（空白页）
    blank = OUT / "_blank.pdf"
    blank_pdf(blank)
    box = [60, 360, 300, 470]
    ops = [
        {"type": "add-text", "page": 0, "x": 60, "y": 790, "text": "旧键黑体 常规 Regular", "font": "hei", "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 760, "text": "微软雅黑 真粗体 Bold", "font": "fam:Microsoft YaHei", "bold": True, "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 730, "text": "黑体 假粗体 FakeBold", "font": "fam:SimHei", "bold": True, "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 700, "text": "楷体 假斜体 FakeItalic", "font": "kai", "italic": True, "size": 18, "color": "#1a5fb4"},
        {"type": "add-text", "page": 0, "x": 60, "y": 670, "text": "Times New Roman real Bold Italic", "font": "fam:Times New Roman", "bold": True, "italic": True, "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 640, "text": "下划线 Underline 与删除线", "font": "yahei", "underline": True, "size": 18, "color": "#c01c28"},
        {"type": "add-text", "page": 0, "x": 330, "y": 640, "text": "删除线 Strike", "font": "yahei", "strike": True, "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 610, "text": "字间距 3pt Spacing", "font": "song", "letterSpacing": 3, "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 580, "text": "透明度 40% Opacity", "font": "hei", "opacity": 0.4, "size": 24, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 297, "y": 540, "text": "相对 x 点居中", "font": "hei", "align": "center", "size": 16, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 297, "y": 515, "text": "相对 x 点右对齐", "font": "hei", "align": "right", "size": 16, "color": "#000000"},
        {"type": "add-shape", "page": 0, "shape": "line", "rect": [297, 500, 297, 560], "stroke": "#26a269", "width": 0.5},
        {"type": "add-shape", "page": 0, "shape": "rect", "rect": box, "stroke": "#26a269", "fill": None, "width": 0.5},
        {"type": "add-text", "page": 0, "x": box[0], "y": box[3] - 14, "width": box[2] - box[0], "align": "center", "lineHeight": 1.5,
         "text": "框内居中自动折行：中文逐字换行，English words wrap by word boundaries, 标点不放在行首。第二句继续写长一点看看效果。", "font": "yahei", "size": 12, "color": "#000000"},
        {"type": "add-shape", "page": 0, "shape": "rect", "rect": [320, 360, 540, 470], "stroke": "#26a269", "fill": None, "width": 0.5},
        {"type": "add-text", "page": 0, "x": 320, "y": 456, "width": 220, "align": "right", "lineHeight": 2.0,
         "text": "Right aligned paragraph in a box with lineHeight 2.0 and automatic wrapping of long English sentences.", "font": "fam:Arial", "size": 11, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 320, "text": "Arial 混排中文自动补字体 Mixed", "font": "fam:Arial", "size": 18, "color": "#000000"},
        {"type": "add-text", "page": 0, "x": 60, "y": 290, "text": "多行文字\n第二行（行距 1.25）\nThird line", "font": "fam:SimSun", "lineHeight": 1.25, "size": 14, "color": "#000000"},
    ]
    res, out = apply(ops, blank, "add_text_styles")
    check("add-text 新样式 执行", res.get("ok"), json.dumps(res, ensure_ascii=False)[:300])
    if res.get("ok"):
        text = text_of(out)
        for needle in ("旧键黑体", "微软雅黑 真粗体", "FakeBold", "FakeItalic", "Bold Italic", "Underline", "Spacing", "Opacity", "居中", "右对齐", "Mixed", "第二行"):
            check(f"add-text 读回文字：{needle}", needle.replace(" ", "") in text.replace(" ", ""))
        check("add-text 折行（框内多行）", "中文逐字换行" in text.replace("\n", "") or "中文逐字" in text, "")
        stream = contents(out)[0]
        check("add-text 假粗体 Tr 2 + 描边宽", b"2 Tr" in stream and b"0.54 w" in stream)
        check("add-text 透明度 ExtGState", b"/DBGS1 gs" in stream)
        check("add-text 下划线 / 删除线线段", stream.count(b" l\nS") >= 2 or stream.count(b"l\nS") >= 2)
        check("add-text 字间距 Tc", b"3 Tc" in stream)
        # 对齐：右对齐行的最后一个字应在 x=297 附近结束；居中行中心在 297 附近
        chars = chars_of(out)
        right = [c for c in chars if 510 < (842 - c["bottom"]) + 0 < 530 or abs(c["y0"] - 515) < 6]
        right = [c for c in chars if abs(c["y0"] - 515 + 3) < 6 and c["x0"] < 400]
        if right:
            check("add-text 相对 x 点右对齐", abs(max(c["x1"] for c in right) - 297) < 1.0, f"末字右边界 {max(c['x1'] for c in right):.2f}")
        center = [c for c in chars if abs(c["y0"] - 540 + 3) < 6 and c["x0"] < 400]
        if center:
            mid = (min(c["x0"] for c in center) + max(c["x1"] for c in center)) / 2
            check("add-text 相对 x 点居中", abs(mid - 297) < 1.0, f"中心 {mid:.2f}")
        boxed = [c for c in chars if 360 < c["y0"] < 470 and c["x0"] < 310]
        if boxed:
            check("add-text 折行不超出框宽", min(c["x0"] for c in boxed) >= box[0] - 0.5 and max(c["x1"] for c in boxed) <= box[2] + 0.5,
                  f"x 范围 {min(c['x0'] for c in boxed):.1f}–{max(c['x1'] for c in boxed):.1f}，行数 {len({round(c['y0']) for c in boxed})}")
        render(out, "01-add-text-styles", scale=1.6)

    # ---------------------------------------------------------------- 旋转 90° 页
    rot = OUT / "_rot90.pdf"
    rotated_copy(SYN / "en_single_column.pdf", rot, 90)
    ops = [
        {"type": "add-text", "page": 0, "x": 300, "y": 100, "text": "旋转页 粗体下划线 居中", "font": "fam:Microsoft YaHei", "bold": True, "underline": True, "align": "center", "size": 20, "color": "#c01c28"},
        {"type": "add-text", "page": 0, "x": 400, "y": 100, "width": 260, "text": "旋转页上的折行：中文逐字换行，English wraps by words too.", "font": "hei", "italic": True, "size": 14, "color": "#1a5fb4"},
        {"type": "add-shape", "page": 0, "shape": "ellipse", "rect": [320, 400, 380, 500], "stroke": "#c01c28", "fill": "#f6d32d", "width": 2, "opacity": 0.6},
    ]
    res, out = apply(ops, rot, "rot90_add")
    check("旋转 90° 页 add-text / add-shape", res.get("ok") and "旋转页" in text_of(out).replace(" ", ""), json.dumps(res, ensure_ascii=False)[:200])
    if res.get("ok"):
        render(out, "02-rotate90", scale=1.4)
    info = inspect(rot)
    line = info["lines"][0]
    res, out = apply([{"type": "replace-text", "page": 0, "bbox": line["bbox"], "text": line["text"], "newText": line["text"],
                       "style": {"bold": True, "color": "#c01c28", "size": 26}, "dx": -20, "dy": 0}], rot, "rot90_restyle")
    check("旋转 90° 页 replace-text 改样式 + 平移", res.get("ok") and line["text"].split()[0] in text_of(out), json.dumps(res, ensure_ascii=False)[:200])
    if res.get("ok"):
        render(out, "03-rotate90-restyle", scale=1.4)

    # ---------------------------------------------------------------- replace-text：英文
    en = SYN / "en_single_column.pdf"
    info = inspect(en)
    title = info["lines"][0]
    heading = line_by_text(info, "Section 1")
    body = info["lines"][2]
    ops = [
        {"type": "replace-text", "page": 0, "bbox": title["bbox"], "text": title["text"], "newText": title["text"], "style": {"size": 24, "color": "#c01c28", "bold": True}},
        {"type": "replace-text", "page": 0, "bbox": heading["bbox"], "text": heading["text"], "newText": heading["text"], "dx": 120, "dy": 8},
        {"type": "replace-text", "page": 0, "bbox": body["bbox"], "text": body["text"], "newText": "Edited body line with italic, underline and 1pt spacing.",
         "style": {"italic": True, "underline": True, "letterSpacing": 1, "color": "#1a5fb4"}},
    ]
    res, out = apply(ops, en, "en_restyle")
    check("replace-text 英文 执行", res.get("ok"), json.dumps(res, ensure_ascii=False)[:300])
    if res.get("ok"):
        text = text_of(out)
        check("replace-text 只改样式：文字保持", title["text"].replace(" ", "") in text.replace(" ", ""))
        row = "".join(c["text"] for c in chars_of(out) if abs(c["y0"] - body["bbox"][1]) < 2.5)
        check("replace-text 改字+样式：该行只剩新文字", row.replace(" ", "") == "Editedbodylinewithitalic,underlineand1ptspacing.", row)
        chars = chars_of(out)
        before = [c for c in chars_of(en) if c["text"] == "S" and abs(c["x0"] - heading["bbox"][0]) < 1 and abs(c["y0"] - heading["bbox"][1]) < 3]
        after = [c for c in chars if c["text"] == "S" and abs(c["x0"] - heading["bbox"][0] - 120) < 1.5]
        check("replace-text 只移动：整行右移 120pt、上移 8pt", bool(before) and bool(after) and abs((after[0]["y0"] - before[0]["y0"]) - 8) < 0.6,
              f"移动后 x0={after[0]['x0']:.2f}" if after else "未找到移动后的字")
        sizes = {round(c["size"], 1) for c in chars if c["text"] in "Synthetic" and c["y0"] > 730}
        check("replace-text 只改样式：字号 24", 24.0 in sizes, str(sizes))
        render(out, "04-en-restyle", scale=1.6, crop=(0, 0, 952, 560))
    # 未指定 style 也没有 dx/dy：行为与旧版完全一致（见回归部分）；newText 与原文相同时什么都不做
    res, out = apply([{"type": "replace-text", "page": 0, "bbox": title["bbox"], "text": title["text"], "newText": title["text"]}], en, "en_noop")
    check("replace-text 无样式且文字相同：不改动", res.get("ok") and res.get("byType") == {}, json.dumps(res.get("byType")))

    # ---------------------------------------------------------------- replace-text：中文（含换字体、原字体编码不了的新字）
    cn = SYN / "cn_single_column.pdf"
    info = inspect(cn)
    lines = [line for line in info["lines"] if line["editable"] and len(line["text"]) > 6]
    l1, l2, l3 = lines[0], lines[1], lines[2]
    ops = [
        {"type": "replace-text", "page": 0, "bbox": l1["bbox"], "text": l1["text"], "newText": l1["text"], "style": {"font": "fam:KaiTi", "size": l1["size"] * 1.2, "color": "#26a269"}},
        {"type": "replace-text", "page": 0, "bbox": l2["bbox"], "text": l2["text"], "newText": "改字加样式：这一行换成了新内容（粗体删除线）", "style": {"bold": True, "strike": True}},
        {"type": "replace-text", "page": 0, "bbox": l3["bbox"], "text": l3["text"], "newText": l3["text"], "style": {"opacity": 0.35, "italic": True}, "dx": 30, "dy": -4},
    ]
    res, out = apply(ops, cn, "cn_restyle")
    check("replace-text 中文 执行", res.get("ok"), json.dumps(res, ensure_ascii=False)[:300])
    if res.get("ok"):
        text = text_of(out).replace(" ", "")
        check("replace-text 中文 换字体后文字保持", l1["text"].replace(" ", "")[:8] in text)
        check("replace-text 中文 改字：新内容出现", "这一行换成了新内容" in text)
        check("replace-text 中文 改字：旧内容消失", l2["text"].replace(" ", "")[:10] not in text)
        render(out, "05-cn-restyle", scale=1.6, crop=(0, 0, 952, 700))

    # ---------------------------------------------------------------- 字体字段
    fields_ok = all({"bold", "italic", "fontKey"} <= set(line) for line in lines)
    check("edit-inspect 新字段 bold / italic / fontKey", fields_ok and l1["fontKey"] == "hei", json.dumps({k: l1.get(k) for k in ("font", "bold", "italic", "fontKey", "fontFamily")}, ensure_ascii=False))
    res, out = apply([{"type": "replace-text", "page": 0, "bbox": l1["bbox"], "text": l1["text"], "newText": l1["text"], "style": {"font": "fam:SimHei", "bold": True, "size": 22}}], cn, "cn_title")
    check("中文标题换黑体加粗", res.get("ok") and l1["text"].strip() in text_of(out), json.dumps(res, ensure_ascii=False)[:200])

    # ---------------------------------------------------------------- 加密 PDF
    enc = SYN / "encrypted_aes256.pdf"
    info = inspect(enc, password=PASSWORD)
    line = next(line for line in info["lines"] if line["editable"])
    ops = [
        {"type": "replace-text", "page": 0, "bbox": line["bbox"], "text": line["text"], "newText": line["text"], "style": {"bold": True, "underline": True}},
        {"type": "add-text", "page": 0, "x": 72, "y": 120, "text": "加密文档新增文字 Encrypted", "font": "fam:Microsoft YaHei", "italic": True, "size": 16, "color": "#c01c28"},
    ]
    res, out = apply(ops, enc, "encrypted_edit", password=PASSWORD)
    ok = res.get("ok")
    if ok:
        import pikepdf
        try:
            pikepdf.open(out).close()
            reopened_without_password = True
        except pikepdf.PasswordError:
            reopened_without_password = False
        check("加密 PDF：输出仍加密", not reopened_without_password)
        added = "".join(c["text"] for c in chars_of(out, password=PASSWORD) if "YaHei" in c["fontname"])
        check("加密 PDF：用密码读回文字", "加密文档新增文字Encrypted" in added.replace(" ", ""), added)
        render(out, "07-encrypted", password=PASSWORD, scale=1.4)
    check("加密 PDF 编辑 执行", ok, json.dumps(res, ensure_ascii=False)[:200])

    # ---------------------------------------------------------------- add-shape
    ops = [
        {"type": "add-shape", "page": 0, "shape": "rect", "rect": [70, 600, 250, 700], "stroke": "#c01c28", "fill": "#f6d32d", "width": 3, "opacity": 0.5},
        {"type": "add-shape", "page": 0, "shape": "ellipse", "rect": [300, 600, 520, 700], "stroke": "#1a5fb4", "fill": None, "width": 2},
        {"type": "add-shape", "page": 0, "shape": "line", "rect": [70, 560, 520, 590], "stroke": "#26a269", "fill": None, "width": 4},
    ]
    res, out = apply(ops, en, "shapes")
    check("add-shape 三种 执行", res.get("ok") and res.get("byType", {}).get("add-shape") == 3 and not res.get("notices"), json.dumps(res, ensure_ascii=False)[:200])
    if res.get("ok"):
        stream = contents(out)[0]
        check("add-shape 内容流：re / 贝塞尔 c / m l S", b" re\n" in stream and b" c\n" in stream and b"B\n" in stream)
        render(out, "08-shapes", scale=1.4, crop=(0, 0, 834, 500))
    body = info_body = inspect(en)["lines"][3]
    x1, y1, x2, y2 = body["bbox"]
    res, out = apply([{"type": "add-shape", "page": 0, "shape": "rect", "rect": [x1 - 1, y1 - 2, (x1 + x2) / 2, y2 + 2], "stroke": None, "fill": "#ffffff"}], en, "shape_cover")
    notices = res.get("notices") or []
    check("add-shape 白色遮盖提示", any(n["code"] == "edit-shape-cover" and n["label"] == "遮盖不删除原内容" and n["text"] == "白色遮盖只是盖住，底下的文字仍可被复制或搜索。" for n in notices),
          json.dumps(notices, ensure_ascii=False))
    if res.get("ok"):
        check("add-shape 遮盖后文字仍可提取", info_body["text"][:20].replace(" ", "") in text_of(out).replace(" ", ""))
        render(out, "09-white-cover", scale=1.4, crop=(0, 0, 834, 500))
    # 后续内容不受形状的图形状态影响：先画形状再加文字，文字颜色正常
    res, out = apply([{"type": "add-shape", "page": 0, "shape": "rect", "rect": [100, 100, 200, 200], "stroke": "#ff0000", "fill": "#00ff00", "width": 5, "opacity": 0.3},
                      {"type": "add-text", "page": 0, "x": 100, "y": 80, "text": "形状之后的文字", "font": "hei", "size": 14, "color": "#000000"}], en, "shape_isolation")
    stream = contents(out)[0] if res.get("ok") else b""
    shape_end = stream.find(b"B\nQ")
    check("add-shape q/Q 隔离图形状态", shape_end > 0 and stream.rfind(b"/DBGS1 gs") < shape_end)

    # ---------------------------------------------------------------- 回归：旧式清单，旧版 vs 新版逐字节比较内容流与字体子集
    two = SYN / "cn_en_two_column.pdf"
    p3 = SYN / "p3" / "chinese_subset.pdf"
    two_info = inspect(two)
    en_info = inspect(en)
    cases = {
        "legacy_add_text": (blank, [{"type": "add-text", "page": 0, "x": 72, "y": 700, "text": "新增文字：测试 ABC\n第二行", "font": "song", "size": 16, "color": "#c03020"},
                                    {"type": "add-text", "page": 0, "x": 72, "y": 600, "text": "黑体 hei", "size": 12}]),
        "legacy_add_text_rot": (rot, [{"type": "add-text", "page": 0, "x": 300, "y": 100, "text": "旋转页旧式新增", "font": "yahei", "size": 18, "color": "#000000"}]),
        "legacy_replace_en": (en, [{"type": "replace-text", "page": 0, "bbox": en_info["lines"][2]["bbox"], "text": en_info["lines"][2]["text"], "newText": en_info["lines"][2]["text"].replace("offline-first", "local-only")}]),
        "legacy_replace_cn": (two, [{"type": "replace-text", "page": 0, "bbox": two_info["lines"][0]["bbox"], "text": two_info["lines"][0]["text"], "newText": "合成样本：双栏中英混排（已改）"}]),
    }
    if p3.exists():
        cases["legacy_replace_subset"] = (p3, [{"type": "replace-text", "page": 0, "bbox": [52.0, 657.03, 262.0, 671.03], "text": "周二另行复核，请保留原有段落。", "newText": "周三再次复核，请保留原有段落和表格。"}])
    if OLD is None:
        print("SKIP 回归对比：没有设置 DOCBOX_BASELINE")
        cases = {}
    for name, (source, ops) in cases.items():
        old_res, old_out = apply(ops, source, f"{name}_old", converter=OLD)
        new_res, new_out = apply(ops, source, f"{name}_new", converter=NEW)
        same = old_res.get("ok") and new_res.get("ok") and contents(old_out) == contents(new_out) and font_streams(old_out) == font_streams(new_out) \
            and old_res.get("notices") == new_res.get("notices")
        check(f"回归 {name}：内容流 / 字体子集 / 提示与旧版一致", same, "" if same else f"old={json.dumps(old_res, ensure_ascii=False)[:150]} new={json.dumps(new_res, ensure_ascii=False)[:150]}")

    failed = [name for name, ok, _ in results if not ok]
    print(f"\n共 {len(results)} 项，失败 {len(failed)} 项" + (f"：{failed}" if failed else ""))
    print(f"PDF：{OUT}\nPNG：{SHOTS}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
