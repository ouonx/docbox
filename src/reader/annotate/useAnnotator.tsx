// v0.7 P2 标注控制器：工具栏、每页叠加层（portal）、批注列表、撤销/重做、保存为标准 PDF 注释。
// v0.7.4 起标注是“编辑”模式里的一组工具：撤销/重做与“另存为”由编辑模式统一处理（undo/redo/payload）；
// 切到“改内容”组时标注仍显示但不响应鼠标（passive）。
// 渲染、文字选择、坐标换算复用 PDF.js；PDF.js 自带编辑器只覆盖 4 种类型且中文 FreeText 外观在 Edge 中不可靠，所以标注层自己实现。
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { Annot, History, Tool, Viewport } from "./model";
import { annotSummary, COLORS, commit, DEFAULT_COLOR, emptyHistory, newId, quadsFromSelection, redo, STAMP_PRESETS, TOOL_LABELS, TYPE_LABELS, undo } from "./model";
import { PageOverlay, type Placement } from "./PageOverlay";
import { Icon } from "../../icons/Icon";
import { SignatureDialog, signatureDataUrl, type SignatureEntry } from "./SignatureDialog";

const AUTHOR_KEY = "docbox.annot.author.v1";
const TOOLS: Tool[] = ["select", "highlight", "underline", "strikeout", "freetext", "note", "ink", "square", "arrow", "stamp", "signature"];
const TOOL_ICON: Record<Tool, string> = { select: "drag_indicator", highlight: "ink_highlighter", underline: "format_underlined", strikeout: "strikethrough_s", freetext: "title", note: "sticky_note_2", ink: "draw", square: "crop_square", arrow: "redo", stamp: "approval", signature: "signature" };
const MARKUP = new Set<Tool>(["highlight", "underline", "strikeout"]);
type PageHost = { page: number; div: HTMLElement; host: HTMLElement; vp: Viewport & { scale: number } };
type Existing = { page: number; subtype: string; contents: string; author: string };

function readAuthor() { try { return localStorage.getItem(AUTHOR_KEY) || "DocBox 用户"; } catch { return "DocBox 用户"; } }

type Args = {
  /** 标注工具可用（编辑模式的“标注”组）。 */
  active: boolean;
  /** 只显示、不响应鼠标（编辑模式的“改内容”组）。 */
  passive?: boolean;
  viewer: PDFViewer | null;
  bus: EventBus | null;
  doc: PDFDocumentProxy | null;
  path: string | null;
  goToPage: (page: number) => void;
  /** 每次产生一步新的可撤销修改后调用（编辑模式统一撤销顺序）。 */
  onCommit?: () => void;
};

export type AnnotPayload = { author: string; annotations: Record<string, unknown>[] };

export function useAnnotator({ active, passive = false, viewer, bus, doc, path, goToPage, onCommit }: Args) {
  const [history, setHistory] = useState<History>(emptyHistory);
  const [tool, setToolState] = useState<Tool>("select");
  const [colors, setColors] = useState<Record<Tool, string>>(DEFAULT_COLOR);
  const [strokeWidth, setStrokeWidth] = useState(2);
  const [fontSize, setFontSize] = useState(14);
  const [stampText, setStampText] = useState(STAMP_PRESETS[0]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<Placement>(null);
  const [signDialog, setSignDialog] = useState(false);
  const [hosts, setHosts] = useState<PageHost[]>([]);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [author, setAuthor] = useState(readAuthor);
  const [existing, setExisting] = useState<Existing[] | null>(null);
  const hostMap = useRef(new Map<number, HTMLElement>());
  const annots = history.present;
  const color = colors[tool];
  const visible = active || passive;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  // 换文件：清空标注与历史（编辑预览换了显示文件时 doc 会变，但原文件没变，标注保留）
  useEffect(() => {
    setHistory(emptyHistory); setSelectedId(null); setEditingId(null); setPlacement(null); setMessage(null);
    hostMap.current.forEach((host) => host.remove());
    hostMap.current = new Map();
  }, [path]);
  useEffect(() => { setExisting(null); }, [doc]);

  // 每页挂一个宿主元素。PDF.js 重置页面（缩放、重新渲染）时会移除未知子元素，所以在渲染事件后重新挂上。
  const syncHosts = useCallback(() => {
    if (!viewer || !doc || !visible) { setHosts([]); return; }
    const next: PageHost[] = [];
    for (let index = 0; index < viewer.pagesCount; index += 1) {
      const view = viewer.getPageView(index) as unknown as { div: HTMLElement; viewport: Viewport & { scale: number } } | undefined;
      if (!view?.div || !view.viewport) continue;
      let host = hostMap.current.get(index);
      if (!host) { host = document.createElement("div"); host.className = "dbx-annot-host"; hostMap.current.set(index, host); }
      if (host.parentElement !== view.div) view.div.appendChild(host);
      next.push({ page: index, div: view.div, host, vp: view.viewport });
    }
    setHosts(next);
  }, [viewer, doc, visible]);

  useEffect(() => {
    if (!bus) return;
    if (!visible) { hostMap.current.forEach((host) => host.remove()); setHosts([]); return; }
    syncHosts();
    const events = ["pagerendered", "pagesinit", "scalechanging", "rotationchanging", "pagesloaded"];
    let frame = 0;
    const handler = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(syncHosts); };
    events.forEach((name) => bus.on(name, handler));
    return () => { cancelAnimationFrame(frame); events.forEach((name) => bus.off(name, handler)); };
  }, [bus, visible, syncHosts]);

  const change = useCallback((next: (present: Annot[]) => Annot[]) => { setHistory((current) => commit(current, next(current.present))); commitRef.current?.(); }, []);
  const create = useCallback((annot: Annot) => change((present) => [...present, annot]), [change]);
  const update = useCallback((annot: Annot) => change((present) => present.map((item) => (item.id === annot.id ? annot : item))), [change]);
  const remove = useCallback((id: string) => { change((present) => present.filter((item) => item.id !== id)); setSelectedId((value) => (value === id ? null : value)); }, [change]);
  /** 丢弃全部未保存标注（保存成功或外壳确认放弃后）。 */
  const clear = useCallback(() => { setHistory(emptyHistory); setSelectedId(null); setEditingId(null); setPlacement(null); }, []);

  const setTool = useCallback((next: Tool) => {
    setToolState(next); setSelectedId(null); setEditingId(null);
    if (next !== "signature") setPlacement(null);
    if (next === "signature") setSignDialog(true);
  }, []);

  // 文字类标注：在文字层上选中文字，松开鼠标后生成
  useEffect(() => {
    if (!active || !MARKUP.has(tool)) return;
    const onUp = () => window.setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      const pages = hosts.map(({ page, div, vp }) => ({ page, div, vp }));
      const found = quadsFromSelection(selection, pages);
      if (!found.size) return;
      const added: Annot[] = [];
      found.forEach(({ quads, text }, page) => added.push({ id: newId(), page, type: tool as "highlight", color: colors[tool], quads, text }));
      change((present) => [...present, ...added]);
      selection.removeAllRanges();
    }, 0);
    document.addEventListener("pointerup", onUp);
    return () => document.removeEventListener("pointerup", onUp);
  }, [active, tool, hosts, colors, change]);

  // 键盘：删除选中、Esc（撤销/重做由编辑模式统一处理）。挂在 window 上，焦点在工具栏按钮或侧栏时也生效。
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (document.querySelector(".reader-modal-layer")) return;
      let handled = true;
      if ((event.key === "Delete" || event.key === "Backspace") && selectedId) remove(selectedId);
      else if (event.key === "Escape") { setSelectedId(null); setPlacement(null); setToolState("select"); }
      else handled = false;
      if (handled) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, selectedId, remove]);

  async function useSignature(entry: SignatureEntry) {
    setSignDialog(false);
    try {
      setPlacement(await signatureDataUrl(entry));
      setToolState("signature");
      setMessage({ text: "在页面上单击放置签名" });
    } catch (reason) {
      setMessage({ text: `读取签名失败：${String(reason)}`, error: true });
    }
  }

  // 批注列表：文件里已有的注释（只读）
  const loadExisting = useCallback(async () => {
    if (!doc || existing) return;
    const found: Existing[] = [];
    for (let index = 1; index <= doc.numPages; index += 1) {
      const page = await doc.getPage(index);
      for (const item of await page.getAnnotations({ intent: "display" }) as { subtype: string; contentsObj?: { str: string }; titleObj?: { str: string } }[]) {
        if (["Link", "Popup", "Widget"].includes(item.subtype)) continue;
        found.push({ page: index - 1, subtype: item.subtype, contents: item.contentsObj?.str ?? "", author: item.titleObj?.str ?? "" });
      }
    }
    setExisting(found);
  }, [doc, existing]);

  const portals = visible ? hosts.map(({ page, host, vp }) => createPortal(
    <PageOverlay passive={!active} page={page} vp={vp} annots={annots.filter((annot) => annot.page === page)} tool={tool} color={color} strokeWidth={strokeWidth} fontSize={fontSize}
      stampText={stampText} placement={placement} selectedId={selectedId} editingId={editingId}
      onSelect={setSelectedId} onEdit={setEditingId} onCreate={create} onUpdate={update} onRemove={remove}
      onPlaced={() => { if (tool !== "signature") setToolState("select"); else { setToolState("select"); setPlacement(null); setMessage(null); } }} />,
    host, `annot-${page}`)) : null;

  const selected = annots.find((annot) => annot.id === selectedId) ?? null;
  const tools = active ? (
    <>
      {TOOLS.map((key) => <button key={key} className={`dbx-annot-tool${tool === key ? " active" : ""}`} onClick={() => setTool(key)} title={MARKUP.has(key) ? `${TOOL_LABELS[key]}：在页面上选中文字` : TOOL_LABELS[key]}><Icon name={TOOL_ICON[key]} size={16} />{TOOL_LABELS[key]}</button>)}
      <span className="reader-sep" />
      {/* 颜色、线宽等选项放在固定的选项区：出现或消失时不挪动左侧工具按钮 */}
      <span className="dbx-annot-options">
      {tool !== "select" && tool !== "signature" ? <span className="dbx-annot-colors">{COLORS.map((value) => <button key={value} className={value === color ? "active" : ""} style={{ background: value }} onClick={() => setColors({ ...colors, [tool]: value })} aria-label={`颜色 ${value}`} />)}</span> : null}
      {["ink", "square", "arrow"].includes(tool) ? <label className="dbx-annot-field">线宽<select value={strokeWidth} onChange={(event) => setStrokeWidth(Number(event.currentTarget.value))}>{[1, 2, 3, 5, 8].map((value) => <option key={value} value={value}>{value}</option>)}</select></label> : null}
      {tool === "freetext" ? <label className="dbx-annot-field">字号<select value={fontSize} onChange={(event) => setFontSize(Number(event.currentTarget.value))}>{[10, 12, 14, 18, 24, 32].map((value) => <option key={value} value={value}>{value}</option>)}</select></label> : null}
      {tool === "stamp" ? <label className="dbx-annot-field">印章<input list="dbx-stamp-presets" value={stampText} onChange={(event) => setStampText(event.currentTarget.value.slice(0, 12))} /><datalist id="dbx-stamp-presets">{STAMP_PRESETS.map((value) => <option key={value} value={value} />)}</datalist></label> : null}
      {tool === "signature" ? <button className="reader-tool text" onClick={() => setSignDialog(true)}>选择签名…</button> : null}
      {selected ? <button className="reader-tool text" onClick={() => remove(selected.id)} title="删除选中（Delete）">删除</button> : null}
      </span>
    </>
  ) : null;

  /** 保存用的注释清单（去掉界面用字段）。 */
  const payload = (): AnnotPayload => ({
    author: author.trim() || "DocBox 用户",
    annotations: annots.map((annot) => {
      const { id: _id, ...rest } = annot;
      void _id;
      if (rest.type === "signature") { const { ratio: _ratio, ...sig } = rest; void _ratio; return sig; }
      if (rest.type === "highlight" || rest.type === "underline" || rest.type === "strikeout") { const { text, ...markup } = rest; return { ...markup, contents: text ?? "" }; }
      return rest;
    }) as Record<string, unknown>[],
  });

  const panel = (
    <div className="dbx-annot-panel">
      <label className="dbx-annot-author">作者 <input value={author} onChange={(event) => { setAuthor(event.currentTarget.value); try { localStorage.setItem(AUTHOR_KEY, event.currentTarget.value); } catch { /* 忽略 */ } }} maxLength={40} /></label>
      <b>本次添加（{annots.length}）{annots.length ? <small>未保存</small> : null}</b>
      {annots.length ? <ul>{[...annots].sort((a, b) => a.page - b.page).map((annot) => (
        <li key={annot.id} className={annot.id === selectedId ? "active" : ""}>
          <button onClick={() => { goToPage(annot.page + 1); setToolState("select"); setSelectedId(annot.id); }}><i style={{ background: annot.color }} />第 {annot.page + 1} 页 · {TYPE_LABELS[annot.type]}<span>{annotSummary(annot)}</span></button>
          <button className="dbx-annot-del" onClick={() => remove(annot.id)} title="删除">✕</button>
        </li>))}</ul> : <p className="reader-side-empty">{active ? "用上方工具添加标注" : "切到顶栏“标注”组添加标注"}</p>}
      <b>文件中已有的注释 {existing ? `（${existing.length}）` : ""}</b>
      {existing === null ? <button className="button ghost small" onClick={() => void loadExisting()} disabled={!doc}>读取已有注释</button>
        : existing.length ? <ul>{existing.map((item, index) => <li key={index}><button onClick={() => goToPage(item.page + 1)}><i />第 {item.page + 1} 页 · {item.subtype}<span>{item.contents.slice(0, 30)}{item.author ? ` — ${item.author}` : ""}</span></button></li>)}</ul>
        : <p className="reader-side-empty">没有已有注释</p>}
    </div>
  );

  const dialog = signDialog ? <SignatureDialog onClose={() => { setSignDialog(false); if (!placement) setToolState("select"); }} onUse={(entry) => void useSignature(entry)} /> : null;

  return {
    tools, portals, panel, dialog, message, payload, clear,
    count: annots.length,
    canUndo: history.past.length > 0, canRedo: history.future.length > 0,
    undo: () => { setHistory(undo); setSelectedId(null); setEditingId(null); },
    redo: () => { setHistory(redo); setSelectedId(null); setEditingId(null); },
  };
}
