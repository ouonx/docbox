// v0.7.4 编辑模式的“改内容”组（原 v0.7 P3 轻量编辑）。
// 与标注共用阅读器的 PDFViewer（连续滚动、抓手、缩放）。每页挂一个叠加层（portal），显示可点击的文字行、图片框，
// 在原位置直接修改文字、拖动文字行、添加文字框、画形状与白色遮盖。
// 所有修改是一份操作清单，每次变化都由转换器从原文件开始重放（edit_pdf_apply）生成预览文件，阅读器换成显示预览；
// 撤销/重做 = 重放更短/更长的清单。保存由编辑模式统一另存为新文件，原文件始终不变。
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { confirmDialog as askConfirm } from "../components/ConfirmDialog";
import { Icon } from "../icons/Icon";
import { QualityNotices, normalizeNotices, type QualityNoticeItem } from "../components/QualityNotice";

type Box = [number, number, number, number];
type TextLine = { id: number; text: string; bbox: Box; size: number; font: string; color: string; editable: boolean; reason: string; angle: number; bold?: boolean; italic?: boolean; fontKey?: string; fontFamily?: string; letterSpacing?: number };
type PageImage = { id: number; bbox: Box; pixels: [number, number]; kind: string; editable: boolean; reason: string };
type Metadata = { info: Record<string, string>; hasXmp: boolean; xmp: Record<string, string>; pageMetadata: number };
type Inspect = { page: number; pages: number; lines: TextLine[]; images: PageImage[]; metadata: Metadata };
export type EditOp = { type: string; page: number; label: string; [key: string]: unknown };
type Vp = { width: number; height: number; scale: number; rotation: number; convertToViewportPoint: (x: number, y: number) => number[]; convertToPdfPoint: (x: number, y: number) => number[] };
type Host = { page: number; host: HTMLElement; vp: Vp; rotate: number };
type Rect = { left: number; top: number; width: number; height: number };
export type ContentTool = "select" | "text" | "rect" | "ellipse" | "line" | "cover";
type Align = "left" | "center" | "right";
type TextStyle = { font: string; size: number; color: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean; letterSpacing: number; opacity: number; align: Align; lineHeight: number };
type ShapeStyle = { stroke: string; fill: string; filled: boolean; width: number; opacity: number };
type Sel =
  | { kind: "line"; page: number; id: number }
  | { kind: "image"; page: number; id: number }
  | { kind: "new-text"; page: number; x: number; y: number; left: number; top: number; width: number | null }
  | null;
type FontFamily = { key: string; label: string; cjk?: boolean };

const BASE_FONTS: FontFamily[] = [
  { key: "hei", label: "黑体" }, { key: "song", label: "宋体" }, { key: "yahei", label: "微软雅黑" }, { key: "kai", label: "楷体" }, { key: "fang", label: "仿宋" },
];
const CSS_FONT: Record<string, string> = { hei: "SimHei", song: "SimSun", yahei: "\"Microsoft YaHei\"", "yahei-bold": "\"Microsoft YaHei\"", kai: "KaiTi", fang: "FangSong" };
const cssFamily = (key?: string) => !key ? "inherit" : key.startsWith("fam:") ? `"${key.slice(4)}", "Microsoft YaHei"` : `${CSS_FONT[key] ?? "inherit"}, "Microsoft YaHei"`;
const TOOL_INFO: Record<ContentTool, { icon: string; label: string; title: string }> = {
  select: { icon: "arrow_selector_tool", label: "选择", title: "点文字直接修改，拖动文字行或图片移动（Esc）" },
  text: { icon: "text_fields", label: "添加文字", title: "单击放置文字，或拖出文本框（按宽度自动换行）" },
  rect: { icon: "crop_square", label: "矩形", title: "拖动画矩形（写入页面内容）" },
  ellipse: { icon: "circle", label: "椭圆", title: "拖动画椭圆（写入页面内容）" },
  line: { icon: "horizontal_rule", label: "直线", title: "拖动画直线（写入页面内容）" },
  cover: { icon: "format_color_fill", label: "白色遮盖", title: "拖动用白色矩形盖住内容（只是盖住，底下文字仍可复制、搜索）" },
};
const SHAPE_TOOLS = new Set<ContentTool>(["rect", "ellipse", "line", "cover"]);
const XMP_PREFIX: Record<string, string> = {
  "http://purl.org/dc/elements/1.1/": "dc", "http://ns.adobe.com/xap/1.0/": "xmp", "http://ns.adobe.com/pdf/1.3/": "pdf",
  "http://ns.adobe.com/xap/1.0/mm/": "xmpMM", "http://ns.adobe.com/photoshop/1.0/": "photoshop",
};
const INFO_LABEL: Record<string, string> = {
  "/Title": "标题", "/Author": "作者", "/Subject": "主题", "/Keywords": "关键词", "/Creator": "创建工具", "/Producer": "生成程序",
  "/CreationDate": "创建时间", "/ModDate": "修改时间", "/Trapped": "陷印",
};
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const short = (text: string, max = 18) => (text.length > max ? `${text.slice(0, max)}…` : text);
const round2 = (value: number) => Math.round(value * 100) / 100;
const xmpName = (key: string) => {
  const match = /^\{(.+)\}(.+)$/.exec(key);
  return match ? `${XMP_PREFIX[match[1]] ?? "其他"}:${match[2]}` : key;
};
function pdfDate(value: string) {
  const match = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(value);
  if (!match) return value;
  return `${match[1]}-${match[2] ?? "01"}-${match[3] ?? "01"}${match[4] ? ` ${match[4]}:${match[5] ?? "00"}` : ""}`;
}
/** 页面显示方向“正立”时，文字 y 轴在用户空间中的方向（与后端 _upright 一致）。 */
function upVector(rotation: number): [number, number] {
  switch (((rotation % 360) + 360) % 360) {
    case 90: return [-1, 0];
    case 180: return [0, -1];
    case 270: return [1, 0];
    default: return [0, 1];
  }
}
function rectOf(vp: Vp, bbox: Box): Rect {
  const [x1, y1] = vp.convertToViewportPoint(bbox[0], bbox[1]);
  const [x2, y2] = vp.convertToViewportPoint(bbox[2], bbox[3]);
  return { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}
function pdfBox(vp: Vp, rect: Rect): Box {
  const [ax, ay] = vp.convertToPdfPoint(rect.left, rect.top);
  const [bx, by] = vp.convertToPdfPoint(rect.left + rect.width, rect.top + rect.height);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)].map(round2) as Box;
}
async function imageDataUrl(path: string): Promise<{ url: string; width: number; height: number }> {
  const bytes = new Uint8Array(await invoke<number[]>("read_image_file", { path }));
  const extension = path.split(".").pop()?.toLowerCase() ?? "png";
  const mime = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : `image/${extension}`;
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  const url = `data:${mime};base64,${btoa(binary)}`;
  const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => reject(new Error("无法读取这张图片"));
    image.src = url;
  });
  return { url, ...size };
}
async function pickImage() {
  const selected = await open({ multiple: false, directory: false, filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }] });
  return typeof selected === "string" ? selected : null;
}
function textCss(style: TextStyle, scale: number, fontKey?: string): CSSProperties {
  return {
    fontFamily: cssFamily(style.font || fontKey), fontSize: style.size * scale, color: style.color,
    fontWeight: style.bold ? 700 : 400, fontStyle: style.italic ? "italic" : "normal",
    textDecoration: [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean).join(" ") || "none",
    letterSpacing: style.letterSpacing * scale, opacity: style.opacity, textAlign: style.align, lineHeight: style.lineHeight,
  };
}

type Args = {
  /** “改内容”组可用（编辑模式且不在对比原文件）。 */
  active: boolean;
  viewer: PDFViewer | null;
  bus: EventBus | null;
  doc: PDFDocumentProxy | null;
  /** 原文件。 */
  path: string | null;
  password: string | null;
  page: number;
  onCommit?: () => void;
};

export function useContentEditor({ active, viewer, bus, doc, path, password, page: currentPage, onCommit }: Args) {
  const [ops, setOps] = useState<EditOp[]>([]);
  const [redoOps, setRedoOps] = useState<EditOp[]>([]);
  const [preview, setPreview] = useState<{ source: string; file: string } | null>(null);
  const [compare, setCompare] = useState(false);
  const [notices, setNotices] = useState<QualityNoticeItem[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [infos, setInfos] = useState<Record<string, Inspect>>({});
  const [tool, setToolState] = useState<ContentTool>("select");
  const [sel, setSel] = useState<Sel>(null);
  const [draft, setDraft] = useState("");
  const [textStyle, setTextStyle] = useState<TextStyle>({ font: "hei", size: 14, color: "#1f2937", bold: false, italic: false, underline: false, strike: false, letterSpacing: 0, opacity: 1, align: "left", lineHeight: 1.25 });
  const [lineStyle, setLineStyle] = useState<TextStyle | null>(null);
  const lineBase = useRef<TextStyle | null>(null);
  const [shape, setShape] = useState<ShapeStyle>({ stroke: "#d92d20", fill: "#fde68a", filled: false, width: 1.5, opacity: 1 });
  const [fonts, setFonts] = useState<FontFamily[] | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const hostMap = useRef(new Map<number, HTMLElement>());
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  const livePreview = preview && preview.source === path ? preview.file : null;
  /** 阅读器应显示的文件：null = 原文件。 */
  const viewPath = compare ? null : livePreview;
  const shownPath = viewPath ?? path;
  const editing = active && !compare;

  // 换原文件：清空全部修改
  useEffect(() => {
    setOps([]); setRedoOps([]); setPreview(null); setCompare(false); setNotices([]); setBusy(""); setMessage(null);
    setInfos({}); setSel(null); setToolState("select");
    hostMap.current.forEach((host) => host.remove());
    hostMap.current = new Map();
  }, [path]);

  // 系统字体（第一次进入“改内容”时读取；旧转换器没有这个命令时只用内置五种）
  useEffect(() => {
    if (!active || fonts) return;
    invoke<{ families?: FontFamily[] }>("edit_pdf_fonts").then((result) => setFonts(result.families ?? [])).catch(() => setFonts([]));
  }, [active, fonts]);

  // 每页挂宿主元素（PDF.js 重置页面时会移除未知子元素，渲染事件后重新挂上）
  const syncHosts = useCallback(() => {
    if (!viewer || !doc || !editing) { setHosts([]); return; }
    const next: Host[] = [];
    for (let index = 0; index < viewer.pagesCount; index += 1) {
      const view = viewer.getPageView(index) as unknown as { div: HTMLElement; viewport: Vp; pdfPage?: { rotate: number } } | undefined;
      if (!view?.div || !view.viewport) continue;
      let host = hostMap.current.get(index);
      if (!host) { host = document.createElement("div"); host.className = "dbx-edit-host"; hostMap.current.set(index, host); }
      if (host.parentElement !== view.div) view.div.appendChild(host);
      next.push({ page: index, host, vp: view.viewport, rotate: view.pdfPage?.rotate ?? 0 });
    }
    setHosts(next);
  }, [viewer, doc, editing]);
  useEffect(() => {
    if (!bus) return;
    if (!editing) { hostMap.current.forEach((host) => host.remove()); setHosts([]); return; }
    syncHosts();
    const events = ["pagerendered", "pagesinit", "scalechanging", "rotationchanging", "pagesloaded"];
    let frame = 0;
    const handler = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(syncHosts); };
    events.forEach((name) => bus.on(name, handler));
    return () => { cancelAnimationFrame(frame); events.forEach((name) => bus.off(name, handler)); };
  }, [bus, editing, syncHosts]);

  // 读取当前页及前后页的文字行与图片（后端解析内容流，逐页排队）
  const queue = useRef<{ running: boolean; wanted: string[] }>({ running: false, wanted: [] });
  const infosRef = useRef(infos);
  infosRef.current = infos;
  const pump = useCallback(() => {
    const q = queue.current;
    if (q.running) return;
    const key = q.wanted.shift();
    if (!key) return;
    if (infosRef.current[key]) { pump(); return; }
    const [file, pageText] = key.split("|");
    q.running = true;
    invoke<Inspect>("edit_pdf_inspect", { source: file, page: Number(pageText), password }).then((result) => {
      setInfos((all) => ({ ...all, [key]: result }));
    }).catch((reason) => setMessage({ text: `无法读取页面内容：${String(reason)}`, error: true })).finally(() => { q.running = false; pump(); });
  }, [password]);
  useEffect(() => {
    if (!editing || !doc || !shownPath) return;
    const pages = [currentPage - 1, currentPage, currentPage - 2].filter((value) => value >= 0 && value < doc.numPages);
    queue.current.wanted = pages.map((value) => `${shownPath}|${value}`).filter((key) => !infosRef.current[key]);
    pump();
  }, [editing, doc, shownPath, currentPage, pump]);
  const infoOf = (pageIndex: number) => (shownPath ? infos[`${shownPath}|${pageIndex}`] : undefined);

  const selectedLine = sel?.kind === "line" ? infoOf(sel.page)?.lines.find((line) => line.id === sel.id) ?? null : null;
  const selectedImage = sel?.kind === "image" ? infoOf(sel.page)?.images.find((image) => image.id === sel.id) ?? null : null;

  const setTool = useCallback((next: ContentTool) => { setToolState(next); setSel(null); }, []);
  const selectLine = useCallback((pageIndex: number, line: TextLine) => {
    const base: TextStyle = { font: "", size: round2(line.size), color: line.color || "#000000", bold: Boolean(line.bold), italic: Boolean(line.italic), underline: false, strike: false, letterSpacing: round2(line.letterSpacing ?? 0), opacity: 1, align: "left", lineHeight: 1.25 };
    lineBase.current = base;
    setLineStyle(base);
    setDraft(line.text);
    setSel({ kind: "line", page: pageIndex, id: line.id });
  }, []);

  /** 用新的操作清单重放生成预览；失败时保持原状。 */
  async function commit(nextOps: EditOp[], nextRedo: EditOp[], label: string, isNew: boolean) {
    if (!path) return false;
    setBusy(label);
    setMessage(null);
    try {
      if (nextOps.length === 0) {
        setPreview(null);
        setNotices([]);
      } else {
        const result = await invoke<{ destination: string; notices?: unknown }>("edit_pdf_apply", { source: path, destination: null, ops: nextOps, password });
        setPreview({ source: path, file: result.destination });
        setNotices(normalizeNotices(result.notices));
      }
      setOps(nextOps);
      setRedoOps(nextRedo);
      setSel(null);
      setCompare(false);
      if (isNew) commitRef.current?.();
      return true;
    } catch (reason) {
      setMessage({ text: String(reason), error: true });
      return false;
    } finally {
      setBusy("");
    }
  }
  const add = (op: EditOp) => commit([...ops, op], [], "正在应用修改…", true);

  /** 与原行相比改动过的样式项（没改的不传，后端沿用原样式）。 */
  function styleDiff(style: TextStyle | null) {
    const base = lineBase.current;
    if (!style || !base) return null;
    const diff: Record<string, unknown> = {};
    if (style.font) diff.font = style.font;
    (["size", "color", "bold", "italic", "underline", "strike", "letterSpacing", "opacity"] as const).forEach((key) => { if (style[key] !== base[key]) diff[key] = style[key]; });
    return Object.keys(diff).length ? diff : null;
  }
  async function confirmCover(line: TextLine) {
    return askConfirm(`这一行无法从文件内容中删除（${line.reason}）。

继续将用白色遮盖原文再覆写新文字：原文仍保留在文件中，其他人仍可复制、搜索或提取到原文。

确定要遮盖覆写吗？`, { title: "遮盖覆写：原文仍保留", kind: "warning", okLabel: "遮盖并覆写", cancelLabel: "取消" });
  }

  async function applyLine(move?: { dx: number; dy: number }) {
    if (!selectedLine || !sel || sel.kind !== "line") return;
    const line = selectedLine;
    const next = draft.replace(/\r?\n/g, " ");
    const style = styleDiff(lineStyle);
    if (next === line.text && !style && !move) { setSel(null); return; }
    if (!line.editable && !(await confirmCover(line))) return;
    const label = move && next === line.text && !style ? `移动文字：${short(line.text, 14)}`
      : next === line.text ? `改格式：${short(line.text, 14)}`
      : `改字：${short(line.text, 10)} → ${short(next, 10) || "（删除）"}`;
    void add({ type: "replace-text", page: sel.page, bbox: line.bbox, text: line.text, newText: next, ...(style ? { style } : {}), ...(move ? { dx: round2(move.dx), dy: round2(move.dy) } : {}), ...(line.editable ? {} : { allowCover: true }), label: line.editable ? label : `遮盖覆写：${label}` });
  }
  async function moveLine(pageIndex: number, line: TextLine, dx: number, dy: number) {
    if (sel?.kind === "line" && sel.id === line.id && sel.page === pageIndex) { void applyLine({ dx, dy }); return; }
    if (!line.editable && !(await confirmCover(line))) return;
    void add({ type: "replace-text", page: pageIndex, bbox: line.bbox, text: line.text, newText: line.text, dx: round2(dx), dy: round2(dy), ...(line.editable ? {} : { allowCover: true }), label: `移动文字：${short(line.text, 14)}` });
  }
  function applyNewText() {
    if (sel?.kind !== "new-text" || !draft.trim()) return;
    const host = hosts.find((item) => item.page === sel.page);
    const [ux, uy] = upVector(host?.rotate ?? 0);
    const drop = textStyle.size * 0.85;
    const { font, size, color, bold, italic, underline, strike, letterSpacing, opacity, align, lineHeight } = textStyle;
    void add({
      type: "add-text", page: sel.page, x: round2(sel.x - ux * drop), y: round2(sel.y - uy * drop), text: draft,
      font, size, color, bold, italic, underline, strike, letterSpacing, opacity, align, lineHeight,
      ...(sel.width ? { width: round2(sel.width) } : {}),
      label: `添加文字：${short(draft.replace(/\n/g, " "), 14)}`,
    });
  }
  function addShape(pageIndex: number, kind: ContentTool, rect: Box) {
    if (kind === "cover") { void add({ type: "add-shape", page: pageIndex, shape: "rect", rect, stroke: null, fill: "#ffffff", width: 0, opacity: 1, label: "白色遮盖" }); return; }
    const name = kind === "rect" ? "矩形" : kind === "ellipse" ? "椭圆" : "直线";
    void add({ type: "add-shape", page: pageIndex, shape: kind, rect, stroke: shape.stroke, fill: kind !== "line" && shape.filled ? shape.fill : null, width: shape.width, opacity: shape.opacity, label: `画${name}` });
  }

  async function addImage() {
    const file = await pickImage();
    const pageIndex = currentPage - 1;
    const host = hosts.find((item) => item.page === pageIndex);
    if (!file || !host) return;
    try {
      const image = await imageDataUrl(file);
      const width = host.vp.width * 0.35;
      const height = width * (image.height / Math.max(1, image.width));
      const rect = { left: (host.vp.width - width) / 2, top: Math.max(10, (host.vp.height - height) / 2), width, height };
      void add({ type: "add-image", page: pageIndex, rect: pdfBox(host.vp, rect), image: image.url, label: `添加图片：${short(baseName(file), 16)}` });
      setTool("select");
    } catch (reason) {
      setMessage({ text: String(reason), error: true });
    }
  }
  async function replaceImage(pageIndex: number, target: PageImage) {
    const file = await pickImage();
    if (!file) return;
    try {
      const image = await imageDataUrl(file);
      void add({ type: "image-replace", page: pageIndex, bbox: target.bbox, image: image.url, label: `替换图片：${short(baseName(file), 16)}` });
    } catch (reason) {
      setMessage({ text: String(reason), error: true });
    }
  }
  const deleteImage = (pageIndex: number, target: PageImage) => add({ type: "image-delete", page: pageIndex, bbox: target.bbox, label: `删除图片（${target.pixels[0]}×${target.pixels[1]}）` });
  const clearMetadata = (keys: string[] | "all", xmp: boolean, label: string) => void add({ type: "metadata", page: 0, remove: keys, xmp, label });

  // 键盘：删除选中图片、Esc（撤销/重做与保存由编辑模式统一处理）
  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (document.querySelector(".reader-modal-layer, .modal-layer")) return;
      if (event.key === "Escape") { setSel(null); setToolState("select"); }
      else if ((event.key === "Delete" || event.key === "Backspace") && sel?.kind === "image" && selectedImage?.editable && !busy) { event.preventDefault(); void deleteImage(sel.page, selectedImage); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const portals = editing ? hosts.map(({ page: pageIndex, host, vp }) => createPortal(
    <ContentPage page={pageIndex} vp={vp} info={infoOf(pageIndex)} tool={tool} sel={sel?.page === pageIndex ? sel : null} busy={Boolean(busy)}
      draft={draft} onDraft={setDraft} textStyle={textStyle} lineStyle={lineStyle} shape={shape}
      onSelectLine={(line) => selectLine(pageIndex, line)} onSelectImage={(image) => setSel({ kind: "image", page: pageIndex, id: image.id })}
      onNewText={(x, y, left, top, width) => { setDraft(""); setSel({ kind: "new-text", page: pageIndex, x, y, left, top, width }); }}
      onClear={() => setSel(null)} onApplyLine={() => void applyLine()} onApplyNew={applyNewText}
      onMoveLine={(line, dx, dy) => void moveLine(pageIndex, line, dx, dy)}
      onMoveImage={(image, box, label) => void add({ type: "image-move", page: pageIndex, bbox: image.bbox, newBBox: box, label })}
      onShape={(kind, box) => addShape(pageIndex, kind, box)} />,
    host, `edit-${pageIndex}`)) : null;

  const tools = active ? (
    <>
      {(Object.keys(TOOL_INFO) as ContentTool[]).map((key) => (
        <span key={key} className="dbx-tool-wrap">
          {key === "rect" ? <span className="reader-sep" /> : null}
          <button className={`dbx-annot-tool${tool === key ? " active" : ""}`} onClick={() => setTool(key)} disabled={compare} title={TOOL_INFO[key].title}><Icon name={TOOL_INFO[key].icon} size={16} />{TOOL_INFO[key].label}</button>
          {key === "text" ? <button className="dbx-annot-tool" onClick={() => void addImage()} disabled={compare || Boolean(busy)} title="选择图片放到当前页中央"><Icon name="add_photo_alternate" size={16} />添加图片</button> : null}
        </span>
      ))}
      <span className="reader-sep" />
      <button className={`dbx-annot-tool${compare ? " active" : ""}`} onClick={() => setCompare(!compare)} disabled={!ops.length} aria-pressed={compare} title="临时显示原文件，与修改后的预览对比"><Icon name="compare" size={16} />{compare ? "正在看原文件" : "对比原文件"}</button>
    </>
  ) : null;

  const fontOptions = useMemo(() => {
    const system = (fonts ?? []).filter((family) => !BASE_FONTS.some((base) => base.label === family.label));
    return { base: BASE_FONTS, cjk: system.filter((family) => family.cjk), latin: system.filter((family) => !family.cjk) };
  }, [fonts]);
  const pageInfo = infoOf(currentPage - 1);
  const metadata = pageInfo?.metadata ?? Object.values(infos).find((item) => item.metadata)?.metadata;

  const propsPanel = (
    <div className="reader-panel-body dbx-edit-panel">
      {compare ? <p className="dbx-edit-hint">正在显示原文件。再点一次“对比原文件”回到修改后的预览。</p> : null}
      {selectedLine && lineStyle && sel?.kind === "line" ? (
        <section>
          <h3>修改文字</h3>
          <p className="dbx-edit-original" title={selectedLine.text}>{selectedLine.text}</p>
          <p className="dbx-edit-meta">原字体 {selectedLine.font} · {selectedLine.size.toFixed(1)} pt</p>
          <TextFormat value={lineStyle} onChange={setLineStyle} fonts={fontOptions} keepLabel="保持原字体" line />
          {selectedLine.editable
            ? <p className="dbx-edit-hint">在页面上直接改文字，Enter 应用。拖动左侧手柄移动整行。原文字会从文件中删除再写入新文字；不做段落重排。</p>
            : <p className="dbx-edit-warn"><Icon name="info" size={14} />这一行无法从内容中删除（{selectedLine.reason}）。应用后会用白色遮盖再覆写，原文仍保留在文件中，可被复制或搜索。</p>}
          <div className="dbx-edit-actions"><button className="button primary small" onClick={() => void applyLine()} disabled={Boolean(busy)}>{selectedLine.editable ? "应用修改" : "遮盖并覆写…"}</button><button className="button ghost small" onClick={() => setSel(null)}>取消</button></div>
        </section>
      ) : sel?.kind === "new-text" ? (
        <section>
          <h3>添加文字</h3>
          <TextFormat value={textStyle} onChange={setTextStyle} fonts={fontOptions} />
          <p className="dbx-edit-hint">在页面上的文本框里输入，Shift Enter 换行，Enter 添加。{sel.width ? "文字按文本框宽度自动换行。" : "拖出文本框可按宽度自动换行。"}文字写入页面内容（不是注释），嵌入用到的字形。</p>
          <div className="dbx-edit-actions"><button className="button primary small" onClick={applyNewText} disabled={Boolean(busy) || !draft.trim()}>添加</button><button className="button ghost small" onClick={() => setSel(null)}>取消</button></div>
        </section>
      ) : selectedImage && sel?.kind === "image" ? (
        <section>
          <h3>图片</h3>
          <dl className="reader-doc-info">
            <div><dt>像素</dt><dd>{selectedImage.pixels[0]} × {selectedImage.pixels[1]}</dd></div>
            <div><dt>大小</dt><dd>{Math.round(selectedImage.bbox[2] - selectedImage.bbox[0])} × {Math.round(selectedImage.bbox[3] - selectedImage.bbox[1])} pt</dd></div>
            <div><dt>类型</dt><dd>{selectedImage.kind === "inline" ? "内嵌图片" : "图片对象"}</dd></div>
          </dl>
          {selectedImage.editable ? <>
            <p className="dbx-edit-hint">在页面上拖动图片移动位置，拖右下角缩放（保持比例）。删除和替换会把原图片从文件中去掉。</p>
            <div className="dbx-edit-actions"><button className="button small" onClick={() => void replaceImage(sel.page, selectedImage)} disabled={Boolean(busy)}>替换图片…</button><button className="button danger small" onClick={() => void deleteImage(sel.page, selectedImage)} disabled={Boolean(busy)}><Icon name="delete" size={15} />删除</button></div>
          </> : <p className="dbx-edit-warn"><Icon name="info" size={14} />{selectedImage.reason}，暂不能单独修改。</p>}
        </section>
      ) : SHAPE_TOOLS.has(tool) ? (
        <section>
          <h3>{TOOL_INFO[tool].label}</h3>
          {tool === "cover" ? <p className="dbx-edit-warn"><Icon name="info" size={14} />白色遮盖只是盖住，底下的文字仍保留在文件中，可被复制或搜索。要真正删除文字，请点那一行文字把它改空。</p> : <>
            <div className="dbx-edit-row">
              <label className="dbx-edit-field"><span>线条</span><input type="color" value={shape.stroke} onChange={(event) => setShape({ ...shape, stroke: event.currentTarget.value })} /></label>
              <label className="dbx-edit-field"><span>线宽</span><select value={shape.width} onChange={(event) => setShape({ ...shape, width: Number(event.currentTarget.value) })}>{[0.5, 1, 1.5, 2, 3, 5, 8].map((value) => <option key={value} value={value}>{value} pt</option>)}</select></label>
            </div>
            {tool !== "line" ? <div className="dbx-edit-row">
              <label className="dbx-edit-check"><input type="checkbox" checked={shape.filled} onChange={(event) => setShape({ ...shape, filled: event.currentTarget.checked })} />填充</label>
              <label className="dbx-edit-field"><span>填充色</span><input type="color" value={shape.fill} disabled={!shape.filled} onChange={(event) => setShape({ ...shape, fill: event.currentTarget.value })} /></label>
            </div> : null}
            <label className="dbx-edit-field"><span>不透明度 {Math.round(shape.opacity * 100)}%</span><input type="range" min={0.1} max={1} step={0.05} value={shape.opacity} onChange={(event) => setShape({ ...shape, opacity: Number(event.currentTarget.value) })} /></label>
          </>}
          <p className="dbx-edit-hint">在页面上拖动画出。形状写入页面内容（不是注释）。</p>
        </section>
      ) : (
        <section>
          <h3>{tool === "text" ? "添加文字" : "选择要修改的内容"}</h3>
          <p className="dbx-edit-hint">{tool === "text" ? "在页面上单击放置文字，或拖出一个文本框。" : "点页面上的一行文字直接修改，也可以改字体、字号、颜色等；拖动文字行或图片可移动。修改写入页面内容，另存为新文件。"}</p>
          {pageInfo ? <p className="dbx-edit-meta">第 {currentPage} 页 {pageInfo.lines.length} 行文字 · {pageInfo.images.length} 张图片{pageInfo.lines.some((line) => !line.editable) ? ` · ${pageInfo.lines.filter((line) => !line.editable).length} 行只能遮盖` : ""}</p> : editing ? <p className="dbx-edit-meta">正在读取页面内容…</p> : null}
        </section>
      )}
      <section className="dbx-edit-history">
        <h3>修改记录{ops.length ? <small>{ops.length}</small> : null}</h3>
        {ops.length === 0 ? <p className="dbx-edit-meta">还没有修改内容。</p> : (
          <ol>{ops.map((op, index) => <li key={index}><span>{index + 1}</span><b title={op.label}>{op.label}</b>{op.type !== "metadata" ? <em>第 {op.page + 1} 页</em> : null}</li>)}</ol>
        )}
        <QualityNotices notices={notices} />
      </section>
    </div>
  );

  const infoKeys = Object.keys(metadata?.info ?? {});
  const xmpKeys = Object.keys(metadata?.xmp ?? {});
  const metadataEmpty = metadata && infoKeys.length === 0 && !metadata.hasXmp && metadata.pageMetadata === 0;
  const metaPanel = (
    <div className="reader-panel-body dbx-edit-panel">
      <section className="dbx-edit-metadata">
        <h3>文档信息（Info）</h3>
        {!metadata ? <p className="dbx-edit-meta">{editing ? "正在读取…" : "切到“改内容”组后读取。"}</p> : infoKeys.length === 0 ? <p className="dbx-edit-meta">没有文档信息。</p> : (
          <dl>{infoKeys.map((key) => (
            <div key={key}><dt title={key}>{INFO_LABEL[key] ?? key.replace(/^\//, "")}</dt><dd title={metadata.info[key]}>{/Date$/.test(key) ? pdfDate(metadata.info[key]) : metadata.info[key] || "（空）"}</dd>
              <button className="reader-tool" onClick={() => clearMetadata([key], false, `删除元数据：${INFO_LABEL[key] ?? key}`)} disabled={Boolean(busy) || compare} title="删除这一项"><Icon name="close" size={14} /></button></div>
          ))}</dl>
        )}
        <h3>XMP 元数据</h3>
        {!metadata ? null : !metadata.hasXmp ? <p className="dbx-edit-meta">没有 XMP。</p> : <>
          <dl>{xmpKeys.map((key) => <div key={key}><dt title={key}>{xmpName(key)}</dt><dd title={metadata.xmp[key]}>{metadata.xmp[key]}</dd></div>)}</dl>
          <button className="button small" onClick={() => clearMetadata([], true, "删除 XMP 元数据")} disabled={Boolean(busy) || compare}>删除 XMP</button>
        </>}
        {metadata && metadata.pageMetadata > 0 ? <p className="dbx-edit-meta">另有 {metadata.pageMetadata} 页带页面级 XMP，“全部清理”会一并删除。</p> : null}
        <div className="dbx-edit-actions"><button className="button primary small" onClick={() => clearMetadata("all", true, "清理全部元数据")} disabled={!metadata || Boolean(busy) || compare || Boolean(metadataEmpty)}><Icon name="delete" size={15} />全部清理</button></div>
        <p className="dbx-edit-hint">清理标题、作者、创建工具、时间等文档信息和 XMP。保存后在文件“属性 → 详细信息”中不再显示这些内容。</p>
      </section>
    </div>
  );

  return {
    tools, portals, propsPanel, metaPanel, viewPath, busy, message, ops, notices, compare,
    /** 当前修改清单的重放结果（保存时作为写入标注的来源）。 */
    previewFile: livePreview,
    count: ops.length,
    canUndo: ops.length > 0 && !busy, canRedo: redoOps.length > 0 && !busy,
    undo: () => { if (ops.length && !busy) void commit(ops.slice(0, -1), [...redoOps, ops[ops.length - 1]], "正在撤销…", false); },
    redo: () => { if (redoOps.length && !busy) void commit([...ops, redoOps[redoOps.length - 1]], redoOps.slice(0, -1), "正在重做…", false); },
    /** 保存成功或外壳确认放弃后清空。 */
    clear: () => { setOps([]); setRedoOps([]); setPreview(null); setNotices([]); setSel(null); setCompare(false); setMessage(null); },
    setBusy, setMessage,
  };
}

type FontGroups = { base: FontFamily[]; cjk: FontFamily[]; latin: FontFamily[] };

function TextFormat({ value, onChange, fonts, keepLabel, line = false }: { value: TextStyle; onChange: (next: TextStyle) => void; fonts: FontGroups; keepLabel?: string; line?: boolean }) {
  const set = <K extends keyof TextStyle>(key: K, next: TextStyle[K]) => onChange({ ...value, [key]: next });
  const toggle = (key: "bold" | "italic" | "underline" | "strike", icon: string, title: string) => (
    <button className={`dbx-fmt-btn${value[key] ? " active" : ""}`} aria-pressed={value[key]} onClick={() => set(key, !value[key])} title={title}><Icon name={icon} size={18} /></button>
  );
  return (
    <div className="dbx-fmt">
      <label className="dbx-edit-field"><span>字体</span>
        <select value={value.font} onChange={(event) => set("font", event.currentTarget.value)}>
          {keepLabel ? <option value="">{keepLabel}</option> : null}
          <optgroup label="常用">{fonts.base.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</optgroup>
          {fonts.cjk.length ? <optgroup label="中文字体">{fonts.cjk.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</optgroup> : null}
          {fonts.latin.length ? <optgroup label="西文字体">{fonts.latin.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</optgroup> : null}
        </select>
      </label>
      <div className="dbx-edit-row">
        <label className="dbx-edit-field"><span>字号</span><input type="number" min={4} max={200} step={0.5} value={value.size} onChange={(event) => set("size", Math.min(200, Number(event.currentTarget.value) || 0))} onBlur={() => set("size", Math.max(4, value.size || 14))} /></label>
        <label className="dbx-edit-field"><span>颜色</span><input type="color" value={value.color} onChange={(event) => set("color", event.currentTarget.value)} /></label>
      </div>
      <div className="dbx-fmt-row" role="group" aria-label="字形">
        {toggle("bold", "format_bold", "粗体")}
        {toggle("italic", "format_italic", "斜体")}
        {toggle("underline", "format_underlined", "下划线")}
        {toggle("strike", "format_strikethrough", "删除线")}
        {line ? null : <>
          <span className="dbx-fmt-sep" />
          {(["left", "center", "right"] as const).map((align) => <button key={align} className={`dbx-fmt-btn${value.align === align ? " active" : ""}`} aria-pressed={value.align === align} onClick={() => set("align", align)} title={align === "left" ? "左对齐" : align === "center" ? "居中" : "右对齐"}><Icon name={`format_align_${align}`} size={18} /></button>)}
        </>}
      </div>
      <div className="dbx-edit-row">
        {line ? null : <label className="dbx-edit-field"><span>行距</span><select value={value.lineHeight} onChange={(event) => set("lineHeight", Number(event.currentTarget.value))}>{[1, 1.15, 1.25, 1.5, 2].map((item) => <option key={item} value={item}>{item} 倍</option>)}</select></label>}
        <label className="dbx-edit-field"><span>字距</span><input type="number" min={-5} max={30} step={0.5} value={value.letterSpacing} onChange={(event) => set("letterSpacing", Math.min(30, Number(event.currentTarget.value) || 0))} onBlur={() => set("letterSpacing", Math.max(-5, value.letterSpacing))} /></label>
      </div>
      <label className="dbx-edit-field"><span>不透明度 {Math.round(value.opacity * 100)}%</span><input type="range" min={0.1} max={1} step={0.05} value={value.opacity} onChange={(event) => set("opacity", Number(event.currentTarget.value))} /></label>
    </div>
  );
}

type PageDrag =
  | { kind: "image"; id: number; mode: "move" | "resize"; x0: number; y0: number; rect: Rect; dx: number; dy: number; scale: number }
  | { kind: "line"; id: number; x0: number; y0: number; rect: Rect; dx: number; dy: number; moved: boolean }
  | { kind: "draw"; x0: number; y0: number; x: number; y: number };

type PageProps = {
  page: number; vp: Vp; info: Inspect | undefined; tool: ContentTool; sel: Sel; busy: boolean;
  draft: string; onDraft: (value: string) => void; textStyle: TextStyle; lineStyle: TextStyle | null; shape: ShapeStyle;
  onSelectLine: (line: TextLine) => void; onSelectImage: (image: PageImage) => void;
  onNewText: (x: number, y: number, left: number, top: number, width: number | null) => void;
  onClear: () => void; onApplyLine: () => void; onApplyNew: () => void;
  onMoveLine: (line: TextLine, dx: number, dy: number) => void;
  onMoveImage: (image: PageImage, box: Box, label: string) => void;
  onShape: (kind: ContentTool, box: Box) => void;
};

/** 单页叠加层：文字行、图片框、原位输入框、拖动与画形状。坐标都是页面视口像素。 */
function ContentPage(props: PageProps) {
  const { vp, info, tool, sel, busy, draft, textStyle, lineStyle, shape } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [drag, setDrag] = useState<PageDrag | null>(null);
  const local = (event: ReactPointerEvent) => {
    const box = rootRef.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const selLine = sel?.kind === "line" ? info?.lines.find((line) => line.id === sel.id) : undefined;
  const selKey = sel ? `${sel.kind}-${"id" in sel ? sel.id : `${sel.left},${sel.top}`}` : "";
  useEffect(() => {
    if (sel?.kind === "line") window.setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 0);
    if (sel?.kind === "new-text") window.setTimeout(() => areaRef.current?.focus(), 0);
  }, [selKey, sel?.kind]);

  function capture(event: ReactPointerEvent) { rootRef.current?.setPointerCapture(event.pointerId); }
  function onLayerDown(event: ReactPointerEvent) {
    if (event.button !== 0 || event.target !== rootRef.current || busy) return;
    const p = local(event);
    event.preventDefault();
    if (tool === "select") { props.onClear(); return; }
    capture(event);
    setDrag({ kind: "draw", x0: p.x, y0: p.y, x: p.x, y: p.y });
  }
  function onMove(event: ReactPointerEvent) {
    if (!drag) return;
    const p = local(event);
    if (drag.kind === "draw") setDrag({ ...drag, x: p.x, y: p.y });
    else if (drag.kind === "line") {
      const dx = p.x - drag.x0;
      const dy = p.y - drag.y0;
      setDrag({ ...drag, dx, dy, moved: drag.moved || Math.hypot(dx, dy) > 4 });
    } else if (drag.mode === "move") setDrag({ ...drag, dx: p.x - drag.x0, dy: p.y - drag.y0 });
    else setDrag({ ...drag, scale: Math.max(0.1, (drag.rect.width + p.x - drag.x0) / drag.rect.width) });
  }
  function onUp() {
    if (!drag) return;
    setDrag(null);
    if (drag.kind === "draw") {
      const left = Math.min(drag.x0, drag.x);
      const top = Math.min(drag.y0, drag.y);
      const width = Math.abs(drag.x - drag.x0);
      const height = Math.abs(drag.y - drag.y0);
      if (tool === "text") {
        const [x, y] = vp.convertToPdfPoint(drag.x0 <= drag.x ? drag.x0 : drag.x, top);
        props.onNewText(x, y, left, top, width > 24 ? width / vp.scale : null);
      } else if (tool === "line") {
        if (Math.hypot(width, height) < 4) return;
        const [ax, ay] = vp.convertToPdfPoint(drag.x0, drag.y0);
        const [bx, by] = vp.convertToPdfPoint(drag.x, drag.y);
        props.onShape(tool, [ax, ay, bx, by].map(round2) as Box);
      } else if (SHAPE_TOOLS.has(tool) && width > 3 && height > 3) {
        props.onShape(tool, pdfBox(vp, { left, top, width, height }));
      }
      return;
    }
    if (drag.kind === "line") {
      const line = info?.lines.find((item) => item.id === drag.id);
      if (!line) return;
      if (!drag.moved) { props.onSelectLine(line); return; }
      const [ax, ay] = vp.convertToPdfPoint(drag.rect.left, drag.rect.top);
      const [bx, by] = vp.convertToPdfPoint(drag.rect.left + drag.dx, drag.rect.top + drag.dy);
      props.onMoveLine(line, bx - ax, by - ay);
      return;
    }
    const image = info?.images.find((item) => item.id === drag.id);
    const moved = drag.mode === "move" ? Math.hypot(drag.dx, drag.dy) > 2 : Math.abs(drag.scale - 1) > 0.01;
    if (!image || !moved) return;
    props.onMoveImage(image, pdfBox(vp, imageRect(drag)), drag.mode === "move" ? "移动图片" : `缩放图片（${Math.round(drag.scale * 100)}%）`);
  }
  function startLine(event: ReactPointerEvent, line: TextLine) {
    if (event.button !== 0 || busy) return;
    event.stopPropagation();
    event.preventDefault();
    capture(event);
    const p = local(event);
    setDrag({ kind: "line", id: line.id, x0: p.x, y0: p.y, rect: rectOf(vp, line.bbox), dx: 0, dy: 0, moved: false });
  }
  function startImage(event: ReactPointerEvent, image: PageImage, mode: "move" | "resize") {
    event.stopPropagation();
    event.preventDefault();
    if (event.button !== 0 || busy) return;
    props.onSelectImage(image);
    if (!image.editable) return;
    capture(event);
    const p = local(event);
    setDrag({ kind: "image", id: image.id, mode, x0: p.x, y0: p.y, rect: rectOf(vp, image.bbox), dx: 0, dy: 0, scale: 1 });
  }
  const imageRect = (value: Extract<PageDrag, { kind: "image" }>) => value.mode === "move"
    ? { ...value.rect, left: value.rect.left + value.dx, top: value.rect.top + value.dy }
    : { ...value.rect, width: value.rect.width * value.scale, height: value.rect.height * value.scale };
  const preview = drag?.kind === "draw" ? { left: Math.min(drag.x0, drag.x), top: Math.min(drag.y0, drag.y), width: Math.abs(drag.x - drag.x0), height: Math.abs(drag.y - drag.y0) } : null;
  const s = vp.scale;

  return (
    <div ref={rootRef} className={`dbx-edit-layer tool-${tool}`} onPointerDown={onLayerDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)}>
      {tool === "select" && info ? info.lines.map((line) => {
        const active = selLine?.id === line.id;
        const base = rectOf(vp, line.bbox);
        const moving = drag?.kind === "line" && drag.id === line.id && drag.moved;
        const rect = moving ? { ...base, left: base.left + drag.dx, top: base.top + drag.dy } : base;
        if (active && !moving) return null;
        return <div key={`l${line.id}`} className={`dbx-edit-line${line.editable ? "" : " covered"}${moving ? " moving" : ""}`} style={{ left: rect.left - 2, top: rect.top - 2, width: rect.width + 4, height: rect.height + 4 }}
          title={line.editable ? `单击修改，拖动移动：${line.text}` : `只能遮盖覆写：${line.reason}`} onPointerDown={(event) => startLine(event, line)} />;
      }) : null}
      {selLine && lineStyle && !(drag?.kind === "line" && drag.moved) ? (() => {
        const rect = rectOf(vp, selLine.bbox);
        return <div className="dbx-edit-inplace" style={{ left: rect.left - 3, top: rect.top - 3, minWidth: rect.width + 6, height: rect.height + 6 }}>
          <i className="dbx-edit-grip" title="拖动移动这一行" onPointerDown={(event) => startLine(event, selLine)}><Icon name="drag_indicator" size={14} /></i>
          <input ref={inputRef} value={draft} spellCheck={false} style={{ ...textCss(lineStyle, s, selLine.fontFamily || selLine.fontKey), width: Math.max(rect.width, [...draft].reduce((sum, ch) => sum + (/[⺀-￯]/.test(ch) ? 1 : 0.6), 1) * lineStyle.size * s * 1.05) + 24, height: Math.max(rect.height, lineStyle.size * s * 1.3) + 4 }}
            onChange={(event) => props.onDraft(event.currentTarget.value)} onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); props.onApplyLine(); } else if (event.key === "Escape") props.onClear(); }} />
        </div>;
      })() : null}
      {tool === "select" && info ? info.images.map((image) => {
        const active = sel?.kind === "image" && sel.id === image.id;
        const rect = drag?.kind === "image" && drag.id === image.id ? imageRect(drag) : rectOf(vp, image.bbox);
        return (
          <div key={`i${image.id}`} className={`dbx-edit-image${active ? " active" : ""}${image.editable ? "" : " locked"}`} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
            title={image.editable ? "拖动移动，拖右下角缩放" : image.reason} onPointerDown={(event) => startImage(event, image, "move")}>
            {active && image.editable ? <i className="dbx-edit-handle" onPointerDown={(event) => startImage(event, image, "resize")} /> : null}
          </div>
        );
      }) : null}
      {sel?.kind === "new-text" ? (
        <textarea ref={areaRef} className="dbx-edit-newtext" value={draft} placeholder="输入文字" spellCheck={false}
          style={{ ...textCss(textStyle, s), left: vp.convertToViewportPoint(sel.x, sel.y)[0], top: vp.convertToViewportPoint(sel.x, sel.y)[1], width: sel.width ? sel.width * s : Math.max(160, (draft.split("\n").reduce((max, row) => Math.max(max, row.length), 4) + 2) * textStyle.size * s * 0.6), minHeight: textStyle.size * s * textStyle.lineHeight + 6 }}
          rows={Math.max(1, draft.split("\n").length)}
          onChange={(event) => { const area = event.currentTarget; area.style.height = "auto"; area.style.height = `${area.scrollHeight + 2}px`; props.onDraft(area.value); }} onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); props.onApplyNew(); } else if (event.key === "Escape") props.onClear(); }} />
      ) : null}
      {preview && tool === "text" ? <div className="dbx-edit-draw text" style={preview} /> : null}
      {preview && (tool === "rect" || tool === "cover") ? <div className={`dbx-edit-draw${tool === "cover" ? " cover" : ""}`} style={{ ...preview, borderColor: tool === "cover" ? undefined : shape.stroke, borderWidth: tool === "cover" ? undefined : Math.max(1, shape.width * s), background: tool === "cover" ? "#ffffff" : shape.filled ? shape.fill : "transparent", opacity: tool === "cover" ? 1 : shape.opacity }} /> : null}
      {preview && tool === "ellipse" ? <div className="dbx-edit-draw" style={{ ...preview, borderRadius: "50%", borderColor: shape.stroke, borderWidth: Math.max(1, shape.width * s), background: shape.filled ? shape.fill : "transparent", opacity: shape.opacity }} /> : null}
      {drag?.kind === "draw" && tool === "line" ? <svg className="dbx-edit-svg" width={vp.width} height={vp.height}><line x1={drag.x0} y1={drag.y0} x2={drag.x} y2={drag.y} stroke={shape.stroke} strokeWidth={Math.max(1, shape.width * s)} opacity={shape.opacity} strokeLinecap="round" /></svg> : null}
      {!info && tool === "select" ? <span className="dbx-edit-loading">正在读取本页内容…</span> : null}
    </div>
  );
}
