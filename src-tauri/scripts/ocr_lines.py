"""OCR 行级处理（v0.7.6）：防止整行被误翻转后丢失；把识别行合并成段落。

- create_engine()：RapidOCR 的方向分类偶尔把正常的一行判成“上下颠倒”，翻转后识别成乱码，分数低于
  引擎下限（0.5）就被直接丢掉。这里对可疑行按两个方向各识别一次，取分数高的；仍然低于下限的行计数，
  由 converter.py 生成“可能漏字”提示，不再静默丢弃。
- merge_paragraphs()：供 TXT / Markdown 的“合并成段落”选项使用；行尾被拆开的数字不自动拼接（拼错会改变数值）。
"""
from __future__ import annotations

import re
import statistics

RETRY_SCORE = 0.8       # 低于此分数的行再按相反方向识别一次
FLIP_MAJORITY = 0.5     # 整页超过一半的行（按宽度）被判颠倒时，才认为页面真的倒置


def create_engine():
    from rapidocr import RapidOCR

    class _Engine(RapidOCR):
        """dropped：最近一次识别中，因分数过低没有写入结果的行数。"""

        dropped = 0

        def __call__(self, *args, **kwargs):
            self.dropped = 0
            return super().__call__(*args, **kwargs)

        def run_ocr_steps(self, img, op_record):
            det_res, cls_res, rec_res, crops = super().run_ocr_steps(img, op_record)
            if rec_res.txts is not None and cls_res.cls_res is not None and len(crops) == len(rec_res.txts):
                self._retry(crops, cls_res, rec_res)
            return det_res, cls_res, rec_res, crops

        def _retry(self, crops, cls_res, rec_res) -> None:
            import cv2

            flipped = ["180" in str(label) and score > self.text_cls.cls_thresh for label, score in cls_res.cls_res]
            chosen = suspicious_lines(flipped, [crop.shape[1] for crop in crops], list(rec_res.scores))
            if not chosen:
                return
            # flipped=True 的行已按倒置识别过，另一方向就是原图；反之亦然
            retry = self.recognize_txt([crops[i] if flipped[i] else cv2.rotate(crops[i], cv2.ROTATE_180) for i in chosen])
            texts, scores = list(rec_res.txts), list(rec_res.scores)
            for index, text, score in zip(chosen, retry.txts, retry.scores):
                if text.strip() and score > scores[index]:
                    texts[index], scores[index] = text, score
            rec_res.txts, rec_res.scores = tuple(texts), scores

        def filter_by_text_score(self, ocr_res):
            self.dropped = sum(1 for text, score in zip(ocr_res.txts, ocr_res.scores) if text.strip() and score < self.text_score)
            return super().filter_by_text_score(ocr_res)

    return _Engine()


def suspicious_lines(flipped: list[bool], widths: list[float], scores: list[float]) -> list[int]:
    """需要换方向再识别一次的行号：分数偏低的行，以及“只有少数行被判颠倒”的页面里那些被翻转的行。"""
    total = sum(widths) or 1.0
    minority = sum(width for width, flip in zip(widths, flipped) if flip) / total <= FLIP_MAJORITY
    return [index for index, flip in enumerate(flipped) if scores[index] < RETRY_SCORE or (flip and minority)]


# ---------------------------------------------------------------------------
# 合并成段落
# ---------------------------------------------------------------------------
_SENTENCE_END = re.compile(r"[。！？!?.；;：:…][”’」』）)\"']*$")
_ENDS_WITH_DIGIT = re.compile(r"\d[.,]?$")


def merge_paragraphs(page_size, image_size, records: list[dict], min_confidence: float) -> tuple[list[str], int]:
    """识别记录 → (段落列表, 行尾数字断开的处数)。判断不准时宁可不合并。"""
    from pdf_word import LEADER_LINE, LIST_MARKER, ocr_page_result

    lines = ocr_page_result(page_size, image_size, records, min_confidence).stream
    if not lines:
        return [], 0
    lefts, rights = [line.x0 for line in lines], [line.x1 for line in lines]
    left, right = min(lefts), max(rights)
    width = max(1.0, right - left)
    pitches = [b.top - a.top for a, b in zip(lines, lines[1:]) if 0 < b.top - a.top < 3.5 * max(a.size, b.size)]
    pitch = statistics.median(pitches) if pitches else 0.0

    paragraphs = [_line_text(lines[0])]
    split_numbers = 0
    for last, line in zip(lines, lines[1:]):
        unit = max(4.0, last.size, line.size)
        filled = (last.x1 - left) / width
        starts_new = (
            "\t" in last.text or "\t" in line.text                         # 表格式的行保持原样
            or abs(line.size - last.size) > max(1.5, 0.2 * last.size)       # 标题与正文
            or (pitch and line.top - last.top > 1.4 * pitch)                # 段间距
            or line.top <= last.top
            or line.x0 > last.x0 + 1.2 * unit                               # 首行缩进
            or line.x0 < last.x0 - 4 * unit                                 # 不同栏
            or filled < 0.5                                                 # 明显的短行
            or (filled < 0.88 and _SENTENCE_END.search(last.text))          # 没写满且句子已结束
            or LIST_MARKER.match(line.text)
            or LEADER_LINE.search(last.text)
        )
        if not starts_new and _ENDS_WITH_DIGIT.search(last.text) and line.text[:1].isdigit():
            split_numbers += 1
            starts_new = True
        text = _line_text(line)
        if starts_new:
            paragraphs.append(text)
        else:
            paragraphs[-1] = _join(paragraphs[-1], text)
    return paragraphs, split_numbers


def _line_text(line) -> str:
    return "".join(f"[低置信度：{span.text.strip()}]" if span.low else span.text for span in line.spans)


def _join(previous: str, current: str) -> str:
    from pdf_word import _is_cjk

    if previous.endswith("-") and previous[-2:-1].isalpha() and current[:1].islower():
        return previous[:-1] + current
    if previous and current and not (_is_cjk(previous[-1]) or _is_cjk(current[0])):
        return f"{previous} {current}"
    return previous + current
