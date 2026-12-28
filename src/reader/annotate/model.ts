// v0.7 P2 标注：数据模型。所有坐标均为 PDF 用户空间（PDF.js convertToPdfPoint 的结果），与缩放、旋转无关；
// 保存时原样交给转换器 annotate-pdf（见 src-tauri/scripts/pdf_annotate.py 的清单格式）。

export type Tool = "select" | "highlight" | "underline" | "strikeout" | "freetext" | "note" | "ink" | "square" | "arrow" | "stamp" | "signature";

type Base = { id: string; page: number; color: string };
export type MarkupAnnot = Base & { type: "highlight" | "underline" | "strikeout"; quads: number[][]; text?: string };
export type FreeTextAnnot = Base & { type: "freetext"; rect: number[]; text: string; fontSize: number };
export type NoteAnnot = Base & { type: "note"; rect: number[]; text: string };
export type InkAnnot = Base & { type: "ink"; paths: number[][]; width: number };
export type SquareAnnot = Base & { type: "square"; rect: number[]; width: number };
export type ArrowAnnot = Base & { type: "arrow"; points: number[]; width: number };
export type StampAnnot = Base & { type: "stamp"; rect: number[]; text: string };
export type SignatureAnnot = Base & { type: "signature"; rect: number[]; image: string; ratio: number };
export type Annot = MarkupAnnot | FreeTextAnnot | NoteAnnot | InkAnnot | SquareAnnot | ArrowAnnot | StampAnnot | SignatureAnnot;

export const TOOL_LABELS: Record<Tool, string> = {
  select: "选择", highlight: "高亮", underline: "下划线", strikeout: "删除线", freetext: "文本框", note: "便签",
  ink: "手绘", square: "矩形", arrow: "箭头", stamp: "印章", signature: "签名",
};
export const TYPE_LABELS: Record<Annot["type"], string> = {
  highlight: "高亮", underline: "下划线", strikeout: "删除线", freetext: "文本框", note: "便签",
  ink: "手绘", square: "矩形", arrow: "箭头", stamp: "印章", signature: "签名",
};
export const STAMP_PRESETS = ["已审核", "同意", "草稿", "机密", "作废", "已付款"];
export const COLORS = ["#ffd400", "#d93025", "#1a73e8", "#188038", "#202124"];
export const DEFAULT_COLOR: Record<Tool, string> = {
  select: "#d93025", highlight: "#ffd400", underline: "#1a73e8", strikeout: "#d93025", freetext: "#202124", note: "#ffd400",
  ink: "#d93025", square: "#1a73e8", arrow: "#d93025", stamp: "#c5221f", signature: "#202124",
};

let counter = 0;
export const newId = () => `a${Date.now().toString(36)}${(counter++).toString(36)}`;

/** PDF.js PageViewport 中用到的部分。 */
export type Viewport = {
  width: number; height: number; rotation: number;
  convertToViewportPoint(x: number, y: number): number[];
  convertToPdfPoint(x: number, y: number): number[];
};

export const normRect = (r: number[]) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

/** PDF 矩形 → 视口中的显示框 {x, y, w, h}（旋转页上宽高互换）。 */
export function rectToView(vp: Viewport, rect: number[]) {
  const a = vp.convertToViewportPoint(rect[0], rect[1]);
  const b = vp.convertToViewportPoint(rect[2], rect[3]);
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}
export function viewToRect(vp: Viewport, box: { x: number; y: number; w: number; h: number }) {
  const a = vp.convertToPdfPoint(box.x, box.y);
  const b = vp.convertToPdfPoint(box.x + box.w, box.y + box.h);
  return normRect([a[0], a[1], b[0], b[1]]);
}

/** 平移：视口位移 (dx, dy) 换算为 PDF 位移后应用到注释的所有坐标。 */
export function moveAnnot(annot: Annot, vp: Viewport, dx: number, dy: number): Annot {
  const o = vp.convertToPdfPoint(0, 0);
  const p = vp.convertToPdfPoint(dx, dy);
  const px = p[0] - o[0];
  const py = p[1] - o[1];
  const shift = (values: number[]) => values.map((value, index) => value + (index % 2 ? py : px));
  switch (annot.type) {
    case "highlight": case "underline": case "strikeout": return { ...annot, quads: annot.quads.map(shift) };
    case "ink": return { ...annot, paths: annot.paths.map(shift) };
    case "arrow": return { ...annot, points: shift(annot.points) };
    default: return { ...annot, rect: shift((annot as Extract<Annot, { rect: number[] }>).rect) } as Annot;
  }
}

/** 注释在视口中的外接框，用于选中框与命中测试。 */
export function annotViewBox(annot: Annot, vp: Viewport) {
  let points: number[] = [];
  if (annot.type === "highlight" || annot.type === "underline" || annot.type === "strikeout") points = annot.quads.flat();
  else if (annot.type === "ink") points = annot.paths.flat();
  else if (annot.type === "arrow") points = annot.points;
  else return rectToView(vp, (annot as Extract<Annot, { rect: number[] }>).rect);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = vp.convertToViewportPoint(points[i], points[i + 1]);
    xs.push(x); ys.push(y);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function annotSummary(annot: Annot): string {
  switch (annot.type) {
    case "highlight": case "underline": case "strikeout": return annot.text ? `“${annot.text.slice(0, 24)}”` : "";
    case "freetext": case "note": return annot.text.slice(0, 30);
    case "stamp": return annot.text;
    default: return "";
  }
}

/** 撤销/重做：每次提交保存完整快照（注释数量小，快照成本低）。 */
export type History = { past: Annot[][]; present: Annot[]; future: Annot[][] };
export const emptyHistory: History = { past: [], present: [], future: [] };
export function commit(history: History, next: Annot[]): History {
  if (next === history.present) return history;
  return { past: [...history.past.slice(-99), history.present], present: next, future: [] };
}
export function undo(history: History): History {
  if (!history.past.length) return history;
  return { past: history.past.slice(0, -1), present: history.past[history.past.length - 1], future: [history.present, ...history.future] };
}
export function redo(history: History): History {
  if (!history.future.length) return history;
  return { past: [...history.past, history.present], present: history.future[0], future: history.future.slice(1) };
}

/** 选区 → 每页的 QuadPoints。按 PDF 用户空间（即文字本身的方向）给出左上、右上、左下、右下，
 * 这样页面带 /Rotate 时，下划线、删除线也沿文字基线。同一行相邻的矩形先合并。 */
export function quadsFromSelection(selection: Selection, pages: { page: number; div: HTMLElement; vp: Viewport }[]) {
  const result = new Map<number, { quads: number[][]; text: string }>();
  if (selection.isCollapsed || !selection.rangeCount) return result;
  const rects: DOMRect[] = [];
  for (let i = 0; i < selection.rangeCount; i += 1) rects.push(...Array.from(selection.getRangeAt(i).getClientRects()));
  const byPage = new Map<number, number[][]>();
  for (const rect of rects) {
    if (rect.width < 1 || rect.height < 1) continue;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const target = pages.find(({ div }) => { const b = div.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!target) continue;
    const b = target.div.getBoundingClientRect();
    const list = byPage.get(target.page) ?? [];
    list.push(viewToRect(target.vp, { x: rect.left - b.left, y: rect.top - b.top, w: rect.width, h: rect.height }));
    byPage.set(target.page, list);
  }
  for (const [page, list] of byPage) {
    list.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
    const merged: number[][] = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      const sameLine = last && Math.abs((last[1] + last[3]) / 2 - (r[1] + r[3]) / 2) < Math.min(last[3] - last[1], r[3] - r[1]) * 0.5;
      if (sameLine && r[0] <= last[2] + 3) {
        last[0] = Math.min(last[0], r[0]); last[2] = Math.max(last[2], r[2]);
        last[1] = Math.min(last[1], r[1]); last[3] = Math.max(last[3], r[3]);
      } else if (!(last && r[0] >= last[0] && r[2] <= last[2] && r[1] >= last[1] && r[3] <= last[3])) {
        merged.push([...r]);
      }
    }
    const quads = merged.map(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0]);
    if (quads.length) result.set(page, { quads, text: selection.toString().replace(/\s+/g, " ").trim() });
  }
  return result;
}
