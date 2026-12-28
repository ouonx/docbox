"""v0.7.6 OCR 行级测试：误翻转的行不丢失、倒置页仍能识别、漏字提示、合并成段落。

用法：<sidecar 构建环境的 python> tools/test-ocr-lines.py [输出目录]
先运行 tools/make-test-samples.py 生成样本；样本在别处时用环境变量 DOCBOX_SAMPLES 指定。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "src-tauri" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import converter  # noqa: E402
import ocr_lines  # noqa: E402

SAMPLES = Path(os.environ.get("DOCBOX_SAMPLES") or ROOT / "test-samples")
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.mkdtemp(prefix="docbox-ocr-"))
OUT.mkdir(parents=True, exist_ok=True)
failed = 0


def check(name: str, ok, detail: str = "") -> None:
    global failed
    failed += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  — {detail}" if detail and not ok else ""))


def record(text, x0, x1, row, score=0.99, height=20, pitch=30):
    top = 100 + row * pitch
    return {"text": text, "score": score, "box": [[x0, top], [x1, top], [x1, top + height], [x0, top + height]]}


def merge(*records):
    return ocr_lines.merge_paragraphs((600, 800), (600, 800), list(records), 0.8)


# --- 单元：可疑行 ---
check("少数行被翻转 → 复查", ocr_lines.suspicious_lines([False, True, False], [100, 100, 100], [.99, .99, .99]) == [1])
check("多数行被翻转 → 视为倒置页，不复查", ocr_lines.suspicious_lines([True, True, False], [100, 100, 100], [.99, .99, .99]) == [])
check("低分行总会复查", ocr_lines.suspicious_lines([True, True, False], [100, 100, 100], [.99, .4, .7]) == [1, 2])

# --- 单元：段落合并 ---
check("中文续行直接相连", merge(record("纸间文档盒是一款离", 50, 550, 0), record("线优先的工具。", 50, 300, 1)) == (["纸间文档盒是一款离线优先的工具。"], 0))
check("英文续行补空格", merge(record("The quick brown fox", 50, 550, 0), record("jumps over", 50, 300, 1))[0] == ["The quick brown fox jumps over"])
check("首行缩进另起一段", len(merge(record("第一段写满了整行文字", 50, 550, 0), record("第二段开头", 100, 550, 1))[0]) == 2)
check("段间距另起一段", len(merge(record("一", 50, 550, 0), record("二", 50, 550, 1), record("三", 50, 550, 3))[0]) == 2)
check("列表项各自成段", len(merge(record("1. 拉应力很长很长写满", 50, 550, 0), record("2. 强度", 50, 300, 1))[0]) == 2)
check("数字断行不拼接并计数", merge(record("表格中的数字 12,345.6", 50, 550, 0), record("7 与日期", 50, 300, 1)) == (["表格中的数字 12,345.6", "7 与日期"], 1))
check("低置信度片段有标记", "[低置信度：模糊]" in merge(record("清楚的整行文字写满", 50, 550, 0), record("模糊", 50, 300, 1, score=.6))[0][0])
check("空页", merge() == ([], 0))

# --- 单元：漏字提示 ---
converter._OCR_DROPPED.update({3: 1, 1: 2})
dropped = converter._ocr_dropped_notices()
check("漏字提示写明处数和页号", len(dropped) == 1 and dropped[0]["code"] == "ocr-dropped" and "3 处" in dropped[0]["text"] and "1、3 页" in dropped[0]["text"], str(dropped))
converter._OCR_DROPPED.clear()

# --- 实跑 ---
def make_inputs():
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(SAMPLES / "scan_cn_3p.pdf"))
    page = document[2].render(scale=200 / 72).to_pil().convert("RGB")
    page.save(OUT / "page3.png")
    page.rotate(180).save(OUT / "page3_upside_down.png")
    page = document[1].render(scale=200 / 72).to_pil().convert("RGB")
    page.save(OUT / "page2.png")


def run(source: str, target: str, *extra: str):
    path = OUT / target
    process = subprocess.run([sys.executable, "-B", str(SCRIPTS / "converter.py"), "ocr-document", "--source", str(OUT / source), "--destination", str(path), "--format", "text", *extra],
                             capture_output=True, text=True, encoding="utf-8", timeout=110)
    if process.returncode:
        return process.stderr[-400:], {}
    return path.read_text(encoding="utf-8"), json.loads(process.stdout.strip().splitlines()[-1])


make_inputs()
with ThreadPoolExecutor(3) as pool:
    jobs = [pool.submit(run, "page3.png", "p3.txt"), pool.submit(run, "page3_upside_down.png", "p3u.txt"), pool.submit(run, "page2.png", "p2m.txt", "--merge-lines")]
    (upright, info), (turned, _), (merged, merged_info) = [job.result() for job in jobs]
LOST = "搜索PDF需要保证在阅读器中搜索“文档盒”时能够命中并高亮"
check("第 3 页原先丢失的整行已找回", LOST in upright.replace(" ", ""), upright)
check("没有丢行时不提示漏字", all(item["code"] != "ocr-dropped" for item in info.get("notices", [])), str(info))
check("整页倒置仍能识别", "所有转换都在本机完成" in turned and "施工组织设计应包括工程概况" in turned, turned)
check("合并后跨行句子连续", "本段用于测试中文段落的换行、标点挤压" in merged, merged)
check("合并时数字断行有提示", any(item["code"] == "ocr-split-number" for item in merged_info.get("notices", [])), str(merged_info))
print(f"\n{'全部通过' if not failed else f'{failed} 项失败'}；输出：{OUT}")
raise SystemExit(1 if failed else 0)
