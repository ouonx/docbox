"""扫描页倾斜校正（v0.7.1 §13 第 16 项）：OCR 前检测文字行角度并旋转摆正。

只用 opencv-python-headless 也有的函数：threshold、dilate、findContours、minAreaRect、
getRotationMatrix2D、warpAffine。思路：缩小 → Otsu 二值化 → 横向膨胀把字连成“行块” →
取足够宽的行块的 minAreaRect 角度，按宽度加权取中位数；行块太少或角度分散时不校正。
"""
from __future__ import annotations

import os

MIN_ANGLE = 0.3   # 小于此角度不旋转（避免对端正页面做无谓插值）
MAX_ANGLE = 8.0   # 超过此角度多半是误判（表格/图片），不校正
WORK_SIZE = 1400  # 角度检测时把长边缩到约此像素


def enabled() -> bool:
    return os.environ.get("FNT_OCR_DESKEW", "1") != "0"


def estimate_angle(gray) -> float:
    """返回把页面摆正需要的旋转角度（度，OpenCV 约定：正值为逆时针）。无法可靠判断时返回 0。"""
    import cv2
    import numpy as np

    height, width = gray.shape[:2]
    scale = min(1.0, WORK_SIZE / max(height, width))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    _, binary = cv2.threshold(small, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    # 去掉孤立噪点（扫描件常见椒盐点），再横向膨胀把同一行的字连起来
    binary = cv2.morphologyEx(binary, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2)))
    small_w = small.shape[1]
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(9, small_w // 60), 1))
    lines = cv2.dilate(binary, kernel, iterations=2)
    contours, _ = cv2.findContours(lines, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    angles: list[float] = []
    weights: list[float] = []
    for contour in contours:
        (_, _), (rect_w, rect_h), angle = cv2.minAreaRect(contour)
        if rect_w < rect_h:
            rect_w, rect_h = rect_h, rect_w
            angle -= 90.0
        while angle > 45.0:
            angle -= 90.0
        while angle < -45.0:
            angle += 90.0
        if rect_w < small_w * 0.15 or rect_w < 6 * max(rect_h, 1.0) or rect_h < 2:
            continue  # 只用又长又扁的文字行
        angles.append(angle)
        weights.append(rect_w)
    if len(angles) < 3:
        return 0.0
    order = np.argsort(angles)
    sorted_angles = np.asarray(angles)[order]
    cumulative = np.cumsum(np.asarray(weights)[order])
    median = float(sorted_angles[np.searchsorted(cumulative, cumulative[-1] / 2)])
    spread = float(np.median(np.abs(np.asarray(angles) - median)))
    if spread > 1.5:
        return 0.0  # 各行角度不一致（版式复杂），不冒险
    return median


def deskew(image):
    """返回 (摆正后的图像, 旋转角度, 2×3 仿射矩阵或 None)。未校正时原样返回图像。"""
    import cv2

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    angle = estimate_angle(gray)
    if abs(angle) < MIN_ANGLE or abs(angle) > MAX_ANGLE:
        return image, 0.0, None
    height, width = image.shape[:2]
    matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1.0)
    border = (255, 255, 255) if len(image.shape) == 3 else 255
    rotated = cv2.warpAffine(image, matrix, (width, height), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=border)
    return rotated, angle, matrix


def unrotate_box(box, matrix):
    """把摆正后图像上的识别框坐标映射回原图（用于可搜索 PDF 的文字层与原页面对齐）。"""
    import cv2
    import numpy as np

    inverse = cv2.invertAffineTransform(matrix)
    points = np.asarray(box, dtype=float)
    mapped = points @ inverse[:, :2].T + inverse[:, 2]
    return mapped.tolist()
