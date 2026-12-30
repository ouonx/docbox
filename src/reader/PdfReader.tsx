// 阅读器：基于 PDF.js 的 PDFViewer 组件（连续滚动、按需渲染可见页、文字层、搜索高亮）。
// v0.7.4：也是“编辑”模式的宿主——“改内容”（useContentEditor）与“标注”（useAnnotator）两组工具共用这个视图，
// 统一撤销/重做、一次另存为；抓手平移与以鼠标为中心的缩放见 usePanZoom。
import { Icon } from "../icons/Icon";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { loadPdfjs, openLocalPdf, PasswordCancelled, renderThumbnail, RenderQueue } from "./pdfjs";
import { usePasswordDialog } from "./PasswordDialog";
import { printDocument } from "./print";
import { useAnnotator } from "./annotate/useAnnotator";
import { useSearchResults } from "./search/useSearchResults";
import { SearchResultList } from "./search/SearchResultList";
import { Layer } from "../components/Layer";
import { BackToRead } from "../shell/BackToRead";
import { usePanZoom, MAX_ZOOM, MIN_ZOOM } from "./usePanZoom";
import { useContentEditor } from "../edit/useContentEditor";
import { normalizeNotices, type QualityNoticeItem } from "../components/QualityNotice";

type OutlineNode = { title: string; dest: unknown; items: OutlineNode[]; url?: string | null };
type Position = { page: number; scale: string; time: number };
type EditGroup = "content" | "annot";
type EditPanel = "props" | "annots" | "meta";

const POSITIONS_KEY = "docbox.reader.positions.v1";
const DARK_KEY = "docbox.reader.dark.v1";
const SIDEBAR_KEY = "docbox.reader.sidebar.v1";
const GROUP_KEY = "docbox.edit.group.v1";
const ZOOM_STEPS = [MIN_ZOOM, 0.25, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, MAX_ZOOM];

function readPositions(): Record<string, Position> {
  try { return JSON.parse(localStorage.getItem(POSITIONS_KEY) || "{}") as Record<string, Position>; } catch { return {}; }
}
function savePosition(path: string, position: Omit<Position, "time">) {
  try {
    const all = readPositions();
    all[path.toLowerCase()] = { ...position, time: Date.now() };
    const kept = Object.entries(all).sort((a, b) => b[1].time - a[1].time).slice(0, 200);
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* 本地存储不可用时不记忆位置 */ }
}
function readFlag(key: string, fallback: boolean) {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === "1"; } catch { return fallback; }
}
function writeFlag(key: string, value: boolean) {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch { /* 忽略 */ }
}
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const isTyping = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable));
};

type Props = {
  path: string | null;
  /** 精简模式：结果预览抽屉内使用，只保留翻页、缩放、搜索。 */
  compact?: boolean;
  onOpenFile?: () => void;
  onOpenInReader?: (path: string) => void;
  /** 编辑模式另存为成功后（外壳打开结果文件、记入历史）。 */
  onSaved?: (destination: string, notices: QualityNoticeItem[]) => void;
  /** 文档外壳：由外壳的模式按钮行控制；不传时为精简阅读器。 */
  mode?: ReaderMode;
  /** 转换模式右栏内容（由外壳提供）；传函数时可拿到当前文档的打开密码。 */
  aside?: ReactNode | ((context: { password: string | null }) => ReactNode);
  /** 右栏底部快捷按钮。 */
  onAction?: (action: "convert" | "edit") => void;
  /** 转换 / 编辑模式右栏顶部的“返回阅读”（由外壳切回阅读模式，未保存修改由外壳确认）。 */
  onBackToRead?: () => void;
  /** 状态栏所需信息。 */
  onStatus?: (status: ReaderStatus) => void;
  /** 外壳模式按钮行右侧的工具位（阅读工具、编辑工具与模式按钮同一行）。 */
  toolbarHost?: HTMLElement | null;
};
export type ReaderMode = "read" | "edit" | "convert";
export type ReaderStatus = { page: number; pages: number; scale: number; ready: boolean; dirty: boolean; annotations: number };

export function PdfReader({ path, compact = false, onOpenFile, onOpenInReader, onSaved, mode, aside, onAction, onBackToRead, onStatus, toolbarHost }: Props) {
  const shell = mode !== undefined && !compact;
  const editMode = shell && mode === "edit";
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const parts = useRef<{ bus: EventBus; link: PDFLinkService; find: PDFFindController; viewer: PDFViewer } | null>(null);
  const taskRef = useRef<PDFDocumentLoadingTask | null>(null);
  const openedRef = useRef<{ path: string; view: string } | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scaleLabel, setScaleLabel] = useState("page-width");
  const [scale, setScale] = useState(1);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ current: number; total: number } | null>(null);
  const [findState, setFindState] = useState<number | null>(null);
  const [dark, setDark] = useState(() => readFlag(DARK_KEY, false));
  const passwordRef = useRef<string | null>(null);
  const [password, setPassword] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState<"none" | "thumbs" | "outline">(() => compact ? "none" : readFlag(SIDEBAR_KEY, true) ? "thumbs" : "none");
  const [outline, setOutline] = useState<OutlineNode[] | null>(null);
  const [printing, setPrinting] = useState<{ done: number; total: number; cancel: () => void } | null>(null);
  const [passwordDialog, requestPassword] = usePasswordDialog();
  const [readyTick, setReadyTick] = useState(0);
  const [findParts, setFindParts] = useState<{ find: PDFFindController; bus: EventBus } | null>(null);
  const [group, setGroupState] = useState<EditGroup>(() => { try { return localStorage.getItem(GROUP_KEY) === "annot" ? "annot" : "content"; } catch { return "content"; } });
  const [editPanel, setEditPanel] = useState<EditPanel>(() => (group === "annot" ? "annots" : "props"));
  const [order, setOrder] = useState<{ past: EditGroup[]; future: EditGroup[] }>({ past: [], future: [] });
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ text: string; error?: boolean } | null>(null);

  // 初始化 PDF.js 组件（每个阅读器实例一次）
  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    loadPdfjs().then(({ viewer: v }) => {
      if (disposed || !containerRef.current || !viewerRef.current) return;
      const bus = new v.EventBus();
      const link = new v.PDFLinkService({ eventBus: bus });
      const find = new v.PDFFindController({ eventBus: bus, linkService: link });
      const viewer = new v.PDFViewer({ container: containerRef.current, viewer: viewerRef.current, eventBus: bus, linkService: link, findController: find, textLayerMode: 1, removePageBorders: false, maxCanvasPixels: 16_777_216 });
      link.setViewer(viewer);
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => { setPage(pageNumber); setPageInput(String(pageNumber)); });
      bus.on("scalechanging", ({ scale: next, presetValue }: { scale: number; presetValue?: string }) => { setScale(next); setScaleLabel(presetValue || String(next)); });
      bus.on("updatefindmatchescount", ({ matchesCount }: { matchesCount: { current: number; total: number } }) => setMatches(matchesCount));
      bus.on("updatefindcontrolstate", ({ state, matchesCount }: { state: number; matchesCount: { current: number; total: number } }) => { setFindState(state); if (matchesCount) setMatches(matchesCount); });
      parts.current = { bus, link, find, viewer };
      setFindParts({ find, bus });
      // 页面区大小变化（窗口缩放、侧栏开关、刚显示出来）时重新套用“自动 / 适应宽度 / 适应页面”
      resizeObserver = new ResizeObserver(() => {
        const value = viewer.currentScaleValue;
        if (viewer.pagesCount && ["auto", "page-width", "page-fit"].includes(value)) viewer.currentScaleValue = value;
      });
      resizeObserver.observe(containerRef.current);
      setReadyTick((tick) => tick + 1);
    }).catch((reason) => { setStatus("error"); setError(`阅读器加载失败：${String(reason)}`); });
    return () => { disposed = true; resizeObserver?.disconnect(); void taskRef.current?.destroy(); };
  }, []);

  const goToPage = (target: number) => {
    if (!doc || !parts.current) return;
    parts.current.viewer.currentPageNumber = Math.min(doc.numPages, Math.max(1, Math.round(target)));
  };
  const push = useCallback((kind: EditGroup) => setOrder((current) => ({ past: [...current.past, kind], future: [] })), []);
  const annotator = useAnnotator({
    active: editMode && group === "annot" && status === "ready", passive: editMode && group === "content" && status === "ready",
    viewer: parts.current?.viewer ?? null, bus: parts.current?.bus ?? null, doc, path,
    goToPage: (target) => goToPage(target), onCommit: () => push("annot"),
  });
  const content = useContentEditor({
    active: editMode && group === "content" && status === "ready", viewer: parts.current?.viewer ?? null, bus: parts.current?.bus ?? null,
    doc, path, password, page, onCommit: () => push("content"),
  });
  /** 实际显示的文件：编辑模式下有修改时显示重放后的预览。 */
  const viewPath = path ? (editMode && content.viewPath ? content.viewPath : path) : null;

  // 打开文件。原文件不变、只是换成编辑预览时保留缩放、旋转和滚动位置，并在新文件就绪后才替换，避免闪烁。
  useEffect(() => {
    const p = parts.current;
    if (!p || !path || !viewPath) { setStatus(path ? "loading" : "idle"); return; }
    let cancelled = false;
    const swap = openedRef.current?.path === path && openedRef.current.view !== viewPath;
    const keep = swap ? { scale: p.viewer.currentScaleValue, rotation: p.viewer.pagesRotation, top: containerRef.current?.scrollTop ?? 0, left: containerRef.current?.scrollLeft ?? 0 } : null;
    if (!swap) {
      setStatus("loading"); setError(""); setOutline(null); setMatches(null); setDoc(null); setPage(1); setPageInput("1");
      p.viewer.setDocument(null as unknown as PDFDocumentProxy);
      p.link.setDocument(null, null);
      void taskRef.current?.destroy();
      taskRef.current = null;
      openedRef.current = null;
      passwordRef.current = null;
      setPassword(null);
    }
    openLocalPdf(viewPath, requestPassword(baseName(path)), swap ? passwordRef.current : null).then(({ doc: next, task, password: opened }) => {
      if (cancelled) { void task.destroy(); return; }
      passwordRef.current = opened;
      setPassword(opened);
      const previous = taskRef.current;
      taskRef.current = task;
      openedRef.current = { path, view: viewPath };
      if (keep) {
        p.bus.on("pagesinit", function restore() {
          p.bus.off("pagesinit", restore);
          p.viewer.currentScaleValue = keep.scale;
          p.viewer.pagesRotation = keep.rotation;
          requestAnimationFrame(() => { const container = containerRef.current; if (container) { container.scrollTop = keep.top; container.scrollLeft = keep.left; } });
        });
      } else {
        const saved = readPositions()[path.toLowerCase()];
        p.bus.on("pagesinit", function restore() {
          p.bus.off("pagesinit", restore);
          p.viewer.currentScaleValue = saved?.scale || (compact ? "page-width" : "auto");
          if (saved?.page && saved.page <= next.numPages) p.viewer.currentPageNumber = saved.page;
        });
        p.viewer.pagesRotation = 0;
      }
      p.viewer.setDocument(next);
      p.link.setDocument(next, null);
      setDoc(next);
      setStatus("ready");
      if (previous && previous !== task) void previous.destroy();
      if (!keep) next.getOutline().then((items) => { if (!cancelled) setOutline((items as OutlineNode[] | null) ?? []); }).catch(() => setOutline([]));
    }).catch((reason) => {
      if (cancelled) return;
      if (swap) { content.setMessage({ text: `无法显示修改后的预览：${reason?.message ?? String(reason)}`, error: true }); return; }
      setStatus("error");
      setError(reason instanceof PasswordCancelled ? "未输入密码，无法打开此 PDF。" : `无法打开 PDF：${reason?.message ?? String(reason)}`);
    });
    return () => { cancelled = true; };
    // requestPassword、content 每次渲染都是新对象，不应触发重新打开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, viewPath, readyTick, compact]);

  // 记住阅读位置
  useEffect(() => {
    if (status !== "ready" || !path || compact) return;
    const timer = window.setTimeout(() => savePosition(path, { page, scale: scaleLabel }), 400);
    return () => window.clearTimeout(timer);
  }, [compact, page, path, scaleLabel, status]);

  useEffect(() => { writeFlag(DARK_KEY, dark); }, [dark]);
  useEffect(() => { if (!compact) writeFlag(SIDEBAR_KEY, sidebar !== "none"); }, [compact, sidebar]);

  const runFind = useCallback((type: "" | "again", findPrevious = false) => {
    const p = parts.current;
    if (!p) return;
    if (!query.trim()) { p.bus.dispatch("find", { source: null, type: "", query: "", highlightAll: true }); setMatches(null); setFindState(null); return; }
    p.bus.dispatch("find", { source: null, type, query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious, matchDiacritics: false });
  }, [query]);

  // 搜索词变化或打开了新文件时重新搜索
  useEffect(() => {
    if (!doc) return;
    const timer = window.setTimeout(() => runFind(""), 250);
    return () => window.clearTimeout(timer);
  }, [runFind, doc]);

  const setScaleValue = (value: string) => { if (parts.current) parts.current.viewer.currentScaleValue = value; };
  const getViewer = useCallback(() => parts.current?.viewer ?? null, []);
  const pan = usePanZoom({ containerRef, getViewer, keys: !compact });
  const zoom = (direction: 1 | -1) => {
    const current = parts.current?.viewer.currentScale ?? scale;
    const next = direction > 0 ? ZOOM_STEPS.find((step) => step > current + 0.001) ?? MAX_ZOOM : [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? MIN_ZOOM;
    pan.zoomBy(next / current);
  };

  const searchRef = useRef<HTMLInputElement>(null);

  // 离开编辑模式：丢弃未保存的修改（外壳在切换前已确认）
  useEffect(() => {
    if (editMode) return;
    annotator.clear();
    content.clear();
    setOrder({ past: [], future: [] });
    setSaveMessage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode]);
  useEffect(() => { setOrder({ past: [], future: [] }); setSaveMessage(null); }, [path]);

  const dirty = annotator.count + content.count > 0;
  useEffect(() => {
    onStatus?.({ page, pages: doc?.numPages ?? 0, scale, ready: status === "ready", dirty, annotations: annotator.count });
  }, [page, doc, scale, status, dirty, annotator.count, onStatus]);

  const setGroup = (next: EditGroup) => {
    setGroupState(next);
    setEditPanel(next === "annot" ? "annots" : "props");
    try { localStorage.setItem(GROUP_KEY, next); } catch { /* 忽略 */ }
  };
  const busy = Boolean(content.busy) || saving;
  const canUndo = order.past.length > 0 && !busy;
  const canRedo = order.future.length > 0 && !busy;
  const undoEdit = () => {
    if (!canUndo) return;
    const kind = order.past[order.past.length - 1];
    if (kind === "content" ? !content.canUndo : !annotator.canUndo) return;
    if (kind === "content") content.undo(); else annotator.undo();
    setOrder({ past: order.past.slice(0, -1), future: [...order.future, kind] });
  };
  const redoEdit = () => {
    if (!canRedo) return;
    const kind = order.future[order.future.length - 1];
    if (kind === "content" ? !content.canRedo : !annotator.canRedo) return;
    if (kind === "content") content.redo(); else annotator.redo();
    setOrder({ past: [...order.past, kind], future: order.future.slice(0, -1) });
  };

  /** 另存为：先重放内容修改，再把标注写成标准注释；原文件不变。 */
  async function saveEdits() {
    if (!path || !dirty || busy) return;
    const destination = await save({ defaultPath: path.replace(/\.pdf$/i, "") + (content.count ? "-已编辑.pdf" : "_标注.pdf"), filters: [{ name: "PDF 文档", extensions: ["pdf"] }] });
    if (!destination) return;
    if (destination.toLowerCase() === path.toLowerCase()) { setSaveMessage({ text: "请另存为新文件，不要覆盖原文件。", error: true }); return; }
    setSaving(true);
    setSaveMessage({ text: "正在保存…" });
    try {
      let notices: QualityNoticeItem[] = [];
      if (content.count && !annotator.count) {
        const result = await invoke<{ notices?: unknown }>("edit_pdf_apply", { source: path, destination, ops: content.ops, password });
        notices = normalizeNotices(result.notices);
      } else {
        const source = content.count ? content.previewFile : path;
        if (!source) throw new Error("修改后的预览还没准备好，请稍后再保存");
        const { author, annotations } = annotator.payload();
        const result = await invoke<{ notices?: unknown }>("annotate_pdf", { source, destination, author, annotations, password: password || null });
        notices = [...(content.count ? content.notices : []), ...normalizeNotices(result.notices)];
      }
      annotator.clear();
      content.clear();
      setOrder({ past: [], future: [] });
      setSaveMessage({ text: `已另存为 ${baseName(destination)}` });
      onSaved?.(destination, notices);
    } catch (reason) {
      setSaveMessage({ text: `保存失败：${String(reason)}`, error: true });
    } finally {
      setSaving(false);
    }
  }

  // 编辑模式的撤销 / 重做 / 保存快捷键（挂在 window 上，焦点在工具栏或侧栏时也生效）
  useEffect(() => {
    if (!editMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || document.querySelector(".reader-modal-layer, .modal-layer")) return;
      const key = event.key.toLowerCase();
      if (key === "s") { event.preventDefault(); void saveEdits(); return; }
      if (isTyping(event.target)) return;
      if (key === "z" && !event.shiftKey) { event.preventDefault(); undoEdit(); }
      else if (key === "y" || (key === "z" && event.shiftKey)) { event.preventDefault(); redoEdit(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const onKeyDown = (event: React.KeyboardEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    if (!ctrl) return;
    if (event.key.toLowerCase() === "f") { event.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
    else if (event.key === "=" || event.key === "+") { event.preventDefault(); zoom(1); }
    else if (event.key === "-") { event.preventDefault(); zoom(-1); }
    else if (event.key === "0") { event.preventDefault(); setScaleValue("page-width"); }
    else if (event.key === "1") { event.preventDefault(); setScaleValue("page-actual"); }
    else if (event.key.toLowerCase() === "p" && !compact) { event.preventDefault(); void startPrint(); }
  };

  async function startPrint() {
    if (!doc || printing) return;
    let cancelled = false;
    setPrinting({ done: 0, total: doc.numPages, cancel: () => { cancelled = true; } });
    try {
      await printDocument(doc, (done) => { setPrinting((current) => current ? { ...current, done } : current); return !cancelled; });
    } catch (reason) {
      setError(`打印失败：${String(reason)}`);
    } finally {
      setPrinting(null);
    }
  }

  const searchResults = useSearchResults({ find: findParts?.find ?? null, bus: findParts?.bus ?? null, doc, query, enabled: shell && mode === "read" });
  const findHint = !query.trim() ? "" : findState === 1 ? "未找到" : matches && matches.total > 0 ? `${matches.current} / ${matches.total}` : findState === 3 ? "搜索中…" : "";
  const scaleSelectValue = ["auto", "page-width", "page-fit", "page-actual"].includes(scaleLabel) ? scaleLabel : "custom";
  const handButton = (size = 18) => <button className={`reader-tool${pan.hand ? " active" : ""}`} onClick={() => pan.setHand(!pan.hand)} disabled={!doc} aria-pressed={pan.hand} title={pan.hand ? "关闭抓手（H）" : "抓手：拖动页面（H；也可按住空格或用鼠标中键拖动）"}><Icon name="pan_tool" size={size} /></button>;
  const editMessage = saveMessage ?? content.message ?? annotator.message;

  const editBar = (
    <div className="dbx-annot-bar dbx-edit-bar" role="toolbar" aria-label="编辑工具">
      <div className="dbx-edit-groups" role="tablist" aria-label="编辑分组">
        <button role="tab" aria-selected={group === "content"} className={group === "content" ? "active" : ""} onClick={() => setGroup("content")} title="修改页面上的文字、图片，画形状">改内容{content.count ? <small>{content.count}</small> : null}</button>
        <button role="tab" aria-selected={group === "annot"} className={group === "annot" ? "active" : ""} onClick={() => setGroup("annot")} title="高亮、便签、画笔、印章、签名等标准注释">标注{annotator.count ? <small>{annotator.count}</small> : null}</button>
      </div>
      <span className="reader-sep" />
      {group === "content" ? content.tools : annotator.tools}
      <span className="reader-grow" />
      <button className="reader-tool" onClick={undoEdit} disabled={!canUndo} title="撤销（Ctrl Z）"><Icon name="undo" /></button>
      <button className="reader-tool" onClick={redoEdit} disabled={!canRedo} title="重做（Ctrl Y）"><Icon name="redo" /></button>
      {content.busy ? <em className="dbx-annot-msg">{content.busy}</em> : editMessage ? <em className={`dbx-annot-msg${editMessage.error ? " error" : ""}`} title={editMessage.text}>{editMessage.text}</em> : null}
      <button className="button primary small" onClick={() => void saveEdits()} disabled={!dirty || busy} title="另存为新文件（Ctrl S），原文件不变；标注写成标准注释，其他阅读器也能看到"><Icon name="save_as" size={16} />{saving ? "保存中…" : "另存为…"}</button>
    </div>
  );

  return (
    <div className={`pdf-reader${dark ? " dark" : ""}${compact ? " compact" : ""}${shell ? " in-shell" : ""}${editMode ? " editing" : ""}`} onKeyDown={onKeyDown}>
      {shell ? null : <div className="reader-toolbar" role="toolbar" aria-label="阅读工具栏">
        {!compact ? <button className="reader-tool" onClick={() => setSidebar(sidebar === "none" ? "thumbs" : "none")} title={sidebar === "none" ? "显示侧栏" : "隐藏侧栏"} aria-pressed={sidebar !== "none"}><Icon name="dock_to_left" /></button> : null}
        {onOpenFile ? <button className="reader-tool text" onClick={onOpenFile} title="打开 PDF"><Icon name="folder_open" size={16} />打开</button> : null}
        <span className="reader-sep" />
        <button className="reader-tool" onClick={() => goToPage(page - 1)} disabled={!doc || page <= 1} title="上一页"><Icon name="keyboard_arrow_down" className="rot-180" /></button>
        <form className="reader-page" onSubmit={(event) => { event.preventDefault(); goToPage(Number(pageInput) || page); }}>
          <input value={pageInput} onChange={(event) => setPageInput(event.currentTarget.value.replace(/[^\d]/g, ""))} onBlur={() => setPageInput(String(page))} aria-label="页码" disabled={!doc} />
          <span>/ {doc?.numPages ?? "–"}</span>
        </form>
        <button className="reader-tool" onClick={() => goToPage(page + 1)} disabled={!doc || page >= (doc?.numPages ?? 1)} title="下一页"><Icon name="keyboard_arrow_down" /></button>
        <span className="reader-sep" />
        {handButton()}
        <button className="reader-tool" onClick={() => zoom(-1)} disabled={!doc} title="缩小（Ctrl -；Ctrl + 滚轮）"><Icon name="zoom_out" /></button>
        <select className="reader-zoom" value={scaleSelectValue} onChange={(event) => setScaleValue(event.currentTarget.value)} disabled={!doc} aria-label="缩放">
          <option value="auto">自动</option>
          <option value="page-width">适应宽度</option>
          <option value="page-fit">适应页面</option>
          <option value="page-actual">实际大小</option>
          <option value="custom" hidden>{Math.round(scale * 100)}%</option>
        </select>
        <button className="reader-tool" onClick={() => zoom(1)} disabled={!doc} title="放大（Ctrl +；Ctrl + 滚轮）"><Icon name="zoom_in" /></button>
        <span className="reader-zoom-label">{Math.round(scale * 100)}%</span>
        <span className="reader-grow" />
        <div className="reader-search">
          <Icon name="search" size={16} />
          <input ref={searchRef} value={query} onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); runFind("again", event.shiftKey); } if (event.key === "Escape") setQuery(""); }} placeholder="搜索全文（Ctrl F）" aria-label="搜索全文" disabled={!doc} />
          <em className={findState === 1 ? "none" : ""}>{findHint}</em>
          <button className="reader-tool" onClick={() => runFind("again", true)} disabled={!doc || !query.trim()} title="上一个（Shift Enter）"><Icon name="keyboard_arrow_down" size={16} className="rot-180" /></button>
          <button className="reader-tool" onClick={() => runFind("again")} disabled={!doc || !query.trim()} title="下一个（Enter）"><Icon name="keyboard_arrow_down" size={16} /></button>
        </div>
        <span className="reader-sep" />
        <button className="reader-tool text" onClick={() => setDark(!dark)} title={dark ? "关闭暗色页面" : "暗色页面（只反转 PDF 页面颜色）"} aria-pressed={dark}>暗色页面</button>
        {!compact ? <button className="reader-tool" onClick={() => void startPrint()} disabled={!doc || Boolean(printing)} title="打印（Ctrl P）"><Icon name="print" /></button> : null}
        {compact && path && onOpenInReader ? <button className="reader-tool text" onClick={() => onOpenInReader(path)} title="在阅读器中打开">阅读器</button> : null}
      </div>}
      {shell && toolbarHost ? createPortal(editMode ? editBar : (
        <div className="shell-reader-tools" role="toolbar" aria-label="阅读工具">
          <button className="reader-tool" onClick={() => setSidebar(sidebar === "none" ? "thumbs" : "none")} title={sidebar === "none" ? "显示缩略图" : "隐藏缩略图"} aria-pressed={sidebar !== "none"}><Icon name="dock_to_left" /></button>
          <button className={`reader-tool text${pan.hand ? " active" : ""}`} onClick={() => pan.setHand(!pan.hand)} disabled={!doc} aria-pressed={pan.hand} title="抓手：拖动页面（H；也可按住空格或用鼠标中键拖动）"><Icon name="pan_tool" size={16} /><span>抓手</span></button>
          <button className="reader-tool text" onClick={() => setScaleValue("page-width")} disabled={!doc} title="适应宽度（Ctrl 0）"><Icon name="fit_width" size={16} /><span>适应宽度</span></button>
          <button className="reader-tool text" onClick={() => setScaleValue("page-fit")} disabled={!doc} title="适应页面"><Icon name="fit_page_width" size={16} /><span>适应页面</span></button>
          <button className="reader-tool text" onClick={() => { const viewer = parts.current?.viewer; if (viewer) viewer.pagesRotation = (viewer.pagesRotation + 90) % 360; }} disabled={!doc} title="旋转 90°（只改变查看方向，不修改文件）"><Icon name="rotate_right" size={16} /><span>旋转</span></button>
          <button className="reader-tool text" onClick={() => setDark(!dark)} title={dark ? "关闭暗色页面" : "暗色页面（只反转 PDF 页面颜色）"} aria-pressed={dark}><span>暗色页面</span></button>
          <button className="reader-tool text" onClick={() => void startPrint()} disabled={!doc || Boolean(printing)} title="打印（Ctrl P）"><Icon name="print" size={16} /><span>打印</span></button>
        </div>
      ), toolbarHost) : null}
      <div className="reader-body">
        {sidebar !== "none" && !compact ? (
          <aside className="reader-sidebar">
            <div className="reader-tabs" role="tablist">
              <button role="tab" aria-selected={sidebar === "thumbs"} className={sidebar === "thumbs" ? "active" : ""} onClick={() => setSidebar("thumbs")}>缩略图</button>
              <button role="tab" aria-selected={sidebar === "outline"} className={sidebar === "outline" ? "active" : ""} onClick={() => setSidebar("outline")}>书签目录</button>
            </div>
            {sidebar === "thumbs" ? <ThumbnailList doc={doc} current={page} onSelect={goToPage} /> : <OutlineTree outline={outline} onSelect={(dest) => parts.current?.link.goToDestination(dest as string)} />}
          </aside>
        ) : null}
        <div className="reader-stage">
          <div ref={containerRef} className={`reader-container${pan.grabClass}`} tabIndex={0}>
            <div ref={viewerRef} className="pdfViewer" />
          </div>
          {shell && doc ? (
            <div className="reader-float" role="toolbar" aria-label="翻页与缩放">
              <button className="reader-tool" onClick={() => goToPage(page - 1)} disabled={page <= 1} title="上一页"><Icon name="keyboard_arrow_down" size={18} className="rot-180" /></button>
              <form className="reader-page" onSubmit={(event) => { event.preventDefault(); goToPage(Number(pageInput) || page); }}>
                <input value={pageInput} onChange={(event) => setPageInput(event.currentTarget.value.replace(/[^\d]/g, ""))} onBlur={() => setPageInput(String(page))} aria-label="页码" />
                <span>/ {doc.numPages}</span>
              </form>
              <button className="reader-tool" onClick={() => goToPage(page + 1)} disabled={page >= doc.numPages} title="下一页"><Icon name="keyboard_arrow_down" size={18} /></button>
              <span className="reader-sep" />
              {handButton()}
              <button className="reader-tool" onClick={() => zoom(-1)} title="缩小（Ctrl -；Ctrl + 滚轮）"><Icon name="zoom_out" size={18} /></button>
              <button className="reader-float-zoom" onClick={() => setScaleValue("page-width")} title="点击适应宽度（Ctrl 0）">{Math.round(scale * 100)}%</button>
              <button className="reader-tool" onClick={() => zoom(1)} title="放大（Ctrl +；Ctrl + 滚轮）"><Icon name="zoom_in" size={18} /></button>
            </div>
          ) : null}
          {status === "idle" ? <div className="reader-empty"><b>还没有打开 PDF</b><p>点击“打开”选择文件，或把 PDF 拖到窗口里。</p>{onOpenFile ? <button className="button primary" onClick={onOpenFile}>打开 PDF</button> : null}</div> : null}
          {status === "loading" ? <div className="reader-empty"><p>正在打开…</p></div> : null}
          {status === "error" ? <div className="reader-empty"><b>无法显示</b><p className="error-text">{error}</p>{onOpenFile ? <button className="button ghost" onClick={onOpenFile}>打开其他 PDF</button> : null}</div> : null}
        </div>
        {shell ? (
          <aside className="reader-panel" aria-label={editMode ? "编辑" : mode === "convert" ? "转换" : "查找与文档信息"}>
            {mode !== "read" && onBackToRead ? <BackToRead onClick={onBackToRead} /> : null}
            {editMode ? <>
              <div className="dbx-edit-tabs" role="tablist">
                <button role="tab" aria-selected={editPanel === "props"} className={editPanel === "props" ? "active" : ""} onClick={() => setEditPanel("props")}>修改</button>
                <button role="tab" aria-selected={editPanel === "annots"} className={editPanel === "annots" ? "active" : ""} onClick={() => setEditPanel("annots")}>批注</button>
                <button role="tab" aria-selected={editPanel === "meta"} className={editPanel === "meta" ? "active" : ""} onClick={() => setEditPanel("meta")}>元数据</button>
              </div>
              {editPanel === "props" ? content.propsPanel : editPanel === "annots" ? annotator.panel : content.metaPanel}
            </> : mode === "convert" ? <div className="reader-panel-body">{typeof aside === "function" ? aside({ password }) : aside}</div> : (
              <div className="reader-panel-body">
                <h3>查找</h3>
                <div className="reader-search">
                  <Icon name="search" size={16} />
                  <input ref={searchRef} value={query} onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); runFind("again", event.shiftKey); } if (event.key === "Escape") setQuery(""); }} placeholder="搜索全文（Ctrl F）" aria-label="搜索全文" disabled={!doc} />
                  <em className={findState === 1 ? "none" : ""}>{findHint}</em>
                </div>
                <div className="reader-find-nav">
                  <button className="button ghost small" onClick={() => runFind("again", true)} disabled={!doc || !query.trim()} title="上一个（Shift Enter）">上一个</button>
                  <button className="button ghost small" onClick={() => runFind("again")} disabled={!doc || !query.trim()} title="下一个（Enter）">下一个</button>
                </div>
                <SearchResultList results={searchResults} current={matches?.current ?? 0} query={query} />
                {query.trim() ? null : <>
                <h3>文档</h3>
                <dl className="reader-doc-info">
                  <div><dt>文件</dt><dd title={path ?? ""}>{path ? baseName(path) : "—"}</dd></div>
                  <div><dt>页数</dt><dd>{doc ? `${doc.numPages} 页` : "—"}</dd></div>
                  <div><dt>当前</dt><dd>{doc ? `第 ${page} 页 · ${Math.round(scale * 100)}%` : "—"}</dd></div>
                  <div><dt>目录</dt><dd>{outline === null ? "—" : outline.length ? `${outline.length} 个书签` : "无书签"}</dd></div>
                </dl>
                <p className="reader-pan-hint">拖动页面：按 H 切换抓手，或按住空格 / 鼠标中键拖动。缩放：Ctrl + 滚轮或双指捏合，以鼠标位置为中心。</p>
                </>}
              </div>
            )}
            {mode === "read" && onAction ? <footer className="reader-panel-actions"><button className="button ghost" onClick={() => onAction("convert")} disabled={!doc}><Icon name="swap_horiz" size={16} />转换</button><button className="button ghost" onClick={() => onAction("edit")} disabled={!doc}><Icon name="edit" size={16} />编辑</button></footer> : null}
          </aside>
        ) : null}
      </div>
      {printing ? <Layer className="reader-modal-layer"><div className="reader-modal"><b>正在准备打印</b><p>第 {printing.done} / {printing.total} 页</p><i className="reader-progress"><em style={{ width: `${Math.round((printing.done / Math.max(1, printing.total)) * 100)}%` }} /></i><div><button className="button ghost small" onClick={printing.cancel}>取消</button></div></div></Layer> : null}
      {passwordDialog}
      {annotator.portals}
      {content.portals}
      {annotator.dialog}
    </div>
  );
}

const thumbQueue = new RenderQueue(3);

export function ThumbnailList({ doc, current, onSelect }: { doc: PDFDocumentProxy | null; current: number; onSelect: (page: number) => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const requested = useRef(new Set<number>());
  const urlsRef = useRef<Record<number, string>>({});

  useEffect(() => {
    requested.current = new Set();
    Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    urlsRef.current = {};
    setUrls({});
  }, [doc]);
  useEffect(() => () => Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url)), []);

  useEffect(() => {
    const list = listRef.current;
    if (!doc || !list) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const pageNumber = Number((entry.target as HTMLElement).dataset.page);
        if (requested.current.has(pageNumber)) continue;
        requested.current.add(pageNumber);
        thumbQueue.run(() => renderThumbnail(doc, pageNumber, 110)).then(({ url }) => {
          urlsRef.current[pageNumber] = url;
          setUrls((all) => ({ ...all, [pageNumber]: url }));
        }).catch(() => requested.current.delete(pageNumber));
      }
    }, { root: list, rootMargin: "300px 0px" });
    list.querySelectorAll("[data-page]").forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [doc]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-page="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  if (!doc) return <div className="reader-side-empty">打开 PDF 后显示缩略图</div>;
  return (
    <div className="reader-thumbs" ref={listRef}>
      {Array.from({ length: doc.numPages }, (_, index) => index + 1).map((pageNumber) => (
        <button key={pageNumber} data-page={pageNumber} className={pageNumber === current ? "active" : ""} onClick={() => onSelect(pageNumber)} title={`第 ${pageNumber} 页`}>
          <span>{urls[pageNumber] ? <img src={urls[pageNumber]} alt="" /> : null}</span>
          <small>{pageNumber}</small>
        </button>
      ))}
    </div>
  );
}

function OutlineTree({ outline, onSelect }: { outline: OutlineNode[] | null; onSelect: (dest: unknown) => void }) {
  if (outline === null) return <div className="reader-side-empty">正在读取书签…</div>;
  if (outline.length === 0) return <div className="reader-side-empty">此 PDF 没有书签目录</div>;
  return <div className="reader-outline"><OutlineItems items={outline} onSelect={onSelect} /></div>;
}

function OutlineItems({ items, onSelect }: { items: OutlineNode[]; onSelect: (dest: unknown) => void }) {
  return (
    <ul>
      {items.map((item, index) => <OutlineEntry key={index} item={item} onSelect={onSelect} />)}
    </ul>
  );
}

function OutlineEntry({ item, onSelect }: { item: OutlineNode; onSelect: (dest: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const hasChildren = item.items?.length > 0;
  return (
    <li>
      <div>
        {hasChildren ? <button className="outline-toggle" onClick={() => setOpen(!open)} aria-label={open ? "收起" : "展开"}>{open ? "▾" : "▸"}</button> : <i />}
        <button className="outline-title" onClick={() => item.dest && onSelect(item.dest)} disabled={!item.dest} title={item.title}>{item.title}</button>
      </div>
      {hasChildren && open ? <OutlineItems items={item.items} onSelect={onSelect} /> : null}
    </li>
  );
}
