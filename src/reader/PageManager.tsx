// 可视化页面管理：缩略图网格。前端只维护“页清单”，保存时一次交给后端 compose_pdf（pypdf）生成。
import { Icon } from "../icons/Icon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openLocalPdf, PasswordCancelled, renderThumbnail, RenderQueue } from "./pdfjs";
import { usePasswordDialog } from "./PasswordDialog";
import { parsePageSpec } from "./pageSpec";
import { Slider } from "../components/Slider";
import type { HomeDrop } from "../home/HomePage";
import { TOOLS } from "../product";
import { ORGANIZE_TEXT as T } from "../text/organize";
import { ToolDrop, type ToolDropHandle } from "../tools/ToolDrop";

const ORGANIZE = TOOLS.find((tool) => tool.id === "organize-pdf")!;

type Source = { id: number; path: string; name: string; password: string | null; doc: PDFDocumentProxy; close: () => void; sizes: Map<number, { width: number; height: number }> };
export type PageItem =
  | { key: number; kind: "page"; source: number; page: number; rotate: number }
  | { key: number; kind: "blank"; width: number; height: number; rotate: number };
export type ComposeRequest = { sources: string[]; passwords: (string | null)[]; items: ({ source: number; page: number; rotate: number } | { blank: true; width: number; height: number; rotate: number })[] };

type Props = {
  /** 打开文件选择框，返回所选 PDF 路径 */
  pickPdfs: () => Promise<string[]>;
  /** 选择保存位置并调用后端，成功返回结果路径；用户取消返回 null */
  save: (request: ComposeRequest, suggestedName: string, pageCount: number) => Promise<string | null>;
  /** 注册外部拖入文件的处理函数（Tauri 拖放事件由 App 统一接收） */
  registerDrop: (drop: HomeDrop | null) => void;
  initialPaths?: string[];
};

const A4 = { width: 595.28, height: 841.89 };
let nextKey = 1;
const thumbQueue = new RenderQueue(3);

export function PageManager({ pickPdfs, save, registerDrop, initialPaths }: Props) {
  const [sources, setSources] = useState<Source[]>([]);
  const sourcesRef = useRef<Source[]>([]);
  const [items, setItems] = useState<PageItem[]>([]);
  const [past, setPast] = useState<PageItem[][]>([]);
  const [future, setFuture] = useState<PageItem[][]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [thumbSize, setThumbSize] = useState(132);
  const [loading, setLoading] = useState(Boolean(initialPaths?.length));
  const dropRef = useRef<ToolDropHandle>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [spec, setSpec] = useState("");
  const [specRotate, setSpecRotate] = useState(0);
  const [drag, setDrag] = useState<{ keys: number[]; x: number; y: number; target: number | null } | null>(null);
  const [passwordDialog, requestPassword] = usePasswordDialog();
  const gridRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => { sourcesRef.current = sources; }, [sources]);
  useEffect(() => () => sourcesRef.current.forEach((source) => {
    thumbCache.get(source.doc)?.forEach((promise) => promise.then((thumb) => URL.revokeObjectURL(thumb.url)).catch(() => undefined));
    source.close();
  }), []);

  const commit = useCallback((next: PageItem[] | ((current: PageItem[]) => PageItem[])) => {
    setItems((current) => {
      const value = typeof next === "function" ? next(current) : next;
      if (value === current) return current;
      setPast((stack) => [...stack.slice(-99), current]);
      setFuture([]);
      return value;
    });
  }, []);

  const undo = () => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast(past.slice(0, -1));
    setFuture([items, ...future]);
    setItems(previous);
    setSelected(new Set());
  };
  const redo = () => {
    if (future.length === 0) return;
    const [next, ...rest] = future;
    setFuture(rest);
    setPast([...past, items]);
    setItems(next);
    setSelected(new Set());
  };

  /** 载入 PDF 并把它的页面插入到 index（默认末尾）。 */
  const addPdfs = useCallback(async (paths: string[], index?: number, quiet = false) => {
    const pdfs = paths.filter((path) => path.toLowerCase().endsWith(".pdf"));
    if (pdfs.length === 0) { if (paths.length) setMessage({ kind: "error", text: `${T.onlyPdf}。` }); return; }
    const added: PageItem[] = [];
    const errors: string[] = [];
    for (const path of pdfs) {
      const name = path.split(/[\\/]/).pop() || path;
      setBusy(T.reading(name));
      try {
        const existing = sourcesRef.current.find((source) => source.path.toLowerCase() === path.toLowerCase());
        let source = existing;
        if (!source) {
          const opened = await openLocalPdf(path, requestPassword(name));
          source = { id: sourcesRef.current.length, path, name, password: opened.password, doc: opened.doc, close: () => void opened.task.destroy(), sizes: new Map() };
          sourcesRef.current = [...sourcesRef.current, source];
          setSources(sourcesRef.current);
        }
        for (let page = 0; page < source.doc.numPages; page += 1) added.push({ key: nextKey++, kind: "page", source: source.id, page, rotate: 0 });
      } catch (error) {
        errors.push(error instanceof PasswordCancelled ? T.noPassword(name) : `${name}：${(error as Error)?.message ?? String(error)}`);
      }
    }
    setBusy("");
    if (added.length) {
      // 打开时载入的页不算一步，撤销不会把它们清掉
      (quiet ? setItems : commit)((current) => {
        const at = index === undefined ? current.length : Math.min(Math.max(index, 0), current.length);
        return [...current.slice(0, at), ...added, ...current.slice(at)];
      });
      if (!quiet) setSelected(new Set(added.map((item) => item.key)));
    }
    setMessage(errors.length ? { kind: "error", text: T.partly(errors.join("；")) } : added.length && !quiet ? { kind: "info", text: T.added(added.length) } : null);
  }, [commit, requestPassword]);

  const addRef = useRef(addPdfs);
  addRef.current = addPdfs;
  useEffect(() => {
    let last: "yes" | "no" = "yes";
    const usable = (path: string) => /\.pdf$/i.test(path);
    registerDrop({
      over(paths) {
        if (paths.length) last = paths.some((path) => usable(path) || !/\.[^.\\/]+$/.test(path)) ? "yes" : "no";
        dropRef.current?.over(last);
      },
      leave() { dropRef.current?.over(""); },
      drop(paths) {
        const zone = dropRef.current;
        if (!zone) { void addRef.current(paths); return; }
        if (!paths.some(usable)) { zone.refuse(T.onlyPdf); return; }
        void zone.land().then(() => addRef.current(paths));
      },
    });
    return () => registerDrop(null);
  }, [registerDrop]);
  // 只在打开页面管理时载入一次队列中已有的 PDF（之后保存产生的任务不再回灌到网格）
  const initialRef = useRef(initialPaths);
  useEffect(() => {
    const paths = initialRef.current;
    initialRef.current = undefined;
    if (paths?.length) void addRef.current(paths, undefined, true).finally(() => setLoading(false));
  }, []);

  const selectedItems = useMemo(() => items.filter((item) => selected.has(item.key)), [items, selected]);
  const lastSelectedIndex = useMemo(() => items.reduce((last, item, index) => selected.has(item.key) ? index : last, -1), [items, selected]);
  const insertionIndex = lastSelectedIndex >= 0 ? lastSelectedIndex + 1 : items.length;

  const sizeOf = (item: PageItem) => {
    if (item.kind === "blank") return { width: item.width, height: item.height };
    return sourcesRef.current[item.source]?.sizes.get(item.page) ?? A4;
  };

  const rotate = (delta: number) => {
    if (!selected.size) return;
    commit((current) => current.map((item) => selected.has(item.key) ? { ...item, rotate: (item.rotate + delta + 360) % 360 } : item));
  };
  const remove = () => {
    if (!selected.size) return;
    commit((current) => current.filter((item) => !selected.has(item.key)));
    setSelected(new Set());
  };
  const duplicate = () => {
    if (!selected.size) return;
    const copies = selectedItems.map((item) => ({ ...item, key: nextKey++ }));
    commit((current) => [...current.slice(0, insertionIndex), ...copies, ...current.slice(insertionIndex)]);
    setSelected(new Set(copies.map((item) => item.key)));
  };
  const insertBlank = () => {
    const neighbour = lastSelectedIndex >= 0 ? items[lastSelectedIndex] : items[items.length - 1];
    const size = neighbour ? sizeOf(neighbour) : A4;
    // 相邻页旋转了 90/270 时，空白页取旋转后的朝向（宽高互换）
    const quarter = Boolean(neighbour && neighbour.rotate % 180 !== 0);
    const blank: PageItem = { key: nextKey++, kind: "blank", width: quarter ? size.height : size.width, height: quarter ? size.width : size.height, rotate: 0 };
    commit((current) => [...current.slice(0, insertionIndex), blank, ...current.slice(insertionIndex)]);
    setSelected(new Set([blank.key]));
  };
  const insertFromPdf = async () => {
    const paths = await pickPdfs();
    if (paths.length) await addPdfs(paths, insertionIndex);
  };
  const appendPdf = async () => {
    const paths = await pickPdfs();
    if (paths.length) await addPdfs(paths);
  };
  const clearAll = () => {
    if (!items.length) return;
    commit([]);
    setSelected(new Set());
  };

  const applySpec = () => {
    try {
      const order = parsePageSpec(spec, items.length);
      const next = order.map((index) => ({ ...items[index], key: nextKey++, rotate: (items[index].rotate + specRotate) % 360 }));
      commit(next);
      setSelected(new Set());
      setMessage({ kind: "info", text: T.applied(next.length) });
    } catch (error) {
      setMessage({ kind: "error", text: (error as Error).message });
    }
  };

  const toRequest = (list: PageItem[]): ComposeRequest => {
    const used = [...new Set(list.flatMap((item) => item.kind === "page" ? [item.source] : []))].sort((a, b) => a - b);
    const remap = new Map(used.map((id, index) => [id, index]));
    return {
      sources: used.map((id) => sourcesRef.current[id].path),
      passwords: used.map((id) => sourcesRef.current[id].password),
      items: list.map((item) => item.kind === "page" ? { source: remap.get(item.source)!, page: item.page, rotate: item.rotate } : { blank: true as const, width: item.width, height: item.height, rotate: item.rotate }),
    };
  };
  const runSave = async (list: PageItem[], suffix: string) => {
    if (!list.length) return;
    const first = list.find((item) => item.kind === "page");
    const base = first && first.kind === "page" ? sourcesRef.current[first.source].name.replace(/\.pdf$/i, "") : "页面";
    setBusy(T.making);
    setMessage(null);
    try {
      const output = await save(toRequest(list), `${base}_${suffix}.pdf`, list.length);
      if (output) setMessage({ kind: "info", text: T.saved(list.length, output) });
    } catch (error) {
      setMessage({ kind: "error", text: T.failed(String(error)) });
    } finally {
      setBusy("");
    }
  };

  // 选择：单击只选当前；Ctrl 切换；Shift 连选
  const clickItem = (event: React.MouseEvent, key: number) => {
    if (justDragged.current) return;
    if (event.shiftKey && anchor !== null) {
      const from = items.findIndex((item) => item.key === anchor);
      const to = items.findIndex((item) => item.key === key);
      const [start, end] = from < to ? [from, to] : [to, from];
      const range = items.slice(start, end + 1).map((item) => item.key);
      setSelected(new Set(event.ctrlKey || event.metaKey ? [...selected, ...range] : range));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key); else next.add(key);
      setSelected(next);
    } else {
      setSelected(new Set([key]));
    }
    setAnchor(key);
  };

  // 指针拖拽排序（Tauri 在 Windows 上启用了文件拖放，HTML5 拖放不可用）
  const pointer = useRef<{ key: number; x: number; y: number; started: boolean } | null>(null);
  const justDragged = useRef(false);
  const onPointerDown = (event: React.PointerEvent, key: number) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".page-cell-actions")) return;
    pointer.current = { key, x: event.clientX, y: event.clientY, started: false };
  };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const state = pointer.current;
      if (!state) return;
      if (!state.started) {
        if (Math.hypot(event.clientX - state.x, event.clientY - state.y) < 6) return;
        state.started = true;
        const keys = selected.has(state.key) ? items.filter((item) => selected.has(item.key)).map((item) => item.key) : [state.key];
        if (!selected.has(state.key)) { setSelected(new Set([state.key])); setAnchor(state.key); }
        setDrag({ keys, x: event.clientX, y: event.clientY, target: null });
      }
      const target = dropIndexAt(event.clientX, event.clientY);
      setDrag((current) => current ? { ...current, x: event.clientX, y: event.clientY, target } : current);
      autoScroll(event.clientY);
    };
    const up = () => {
      const state = pointer.current;
      pointer.current = null;
      if (!state?.started) return;
      justDragged.current = true;
      window.setTimeout(() => { justDragged.current = false; }, 0);
      setDrag((current) => {
        if (current && current.target !== null) {
          const moving = new Set(current.keys);
          const target = current.target;
          commit((list) => {
            const before = list.slice(0, target).filter((item) => !moving.has(item.key));
            const after = list.slice(target).filter((item) => !moving.has(item.key));
            const moved = list.filter((item) => moving.has(item.key));
            const next = [...before, ...moved, ...after];
            return next.every((item, index) => item.key === list[index].key) ? list : next;
          });
        }
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  });

  const dropIndexAt = (x: number, y: number): number | null => {
    const grid = gridRef.current;
    if (!grid) return null;
    const cells = Array.from(grid.querySelectorAll<HTMLElement>("[data-index]"));
    if (!cells.length) return 0;
    let best: { index: number; distance: number; after: boolean } | null = null;
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      if (y < rect.top - 12 || y > rect.bottom + 12) continue;
      const centerX = rect.left + rect.width / 2;
      const distance = Math.abs(x - centerX);
      if (!best || distance < best.distance) best = { index: Number(cell.dataset.index), distance, after: x > centerX };
    }
    if (!best) {
      const last = cells[cells.length - 1].getBoundingClientRect();
      return y > last.bottom ? items.length : null;
    }
    return best.index + (best.after ? 1 : 0);
  };
  const autoScroll = (y: number) => {
    const scroller = gridRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    if (y < rect.top + 60) scroller.scrollBy({ top: -18 });
    else if (y > rect.bottom - 60) scroller.scrollBy({ top: 18 });
  };

  // 快捷键挂在 window 上：点击工具栏按钮后焦点不在网格里也能撤销/重做
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest?.("input, select, textarea, .reader-modal-layer")) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key.toLowerCase() === "z" && !event.shiftKey) { event.preventDefault(); undo(); }
    else if (ctrl && (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))) { event.preventDefault(); redo(); }
    else if (ctrl && event.key.toLowerCase() === "a") { event.preventDefault(); setSelected(new Set(items.map((item) => item.key))); }
    else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(); }
    else if (event.key === "Escape") setSelected(new Set());
  };

  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const dragKeys = new Set(drag?.keys ?? []);
  const allPicked = items.length > 0 && selected.size === items.length;
  /** 顺序变过、或者有几个文件时，才写这一页原来在哪 */
  const pageOrigin = (item: PageItem, index: number) => {
    if (item.kind === "blank") return <small>{T.blankPage}</small>;
    const name = sources[item.source]?.name ?? "";
    if (sourceCount < 2 && item.page === index) return null;
    return <small title={name}>{sourceCount > 1 ? `${name.replace(/\.pdf$/i, "")}，` : ""}{T.origin(item.page + 1)}</small>;
  };
  const sourceCount = new Set(items.flatMap((item) => item.kind === "page" ? [item.source] : [])).size;

  return (
    <div className="page-manager" ref={rootRef} tabIndex={-1}>
      {items.length || past.length ? (
        <div className="pm-toolbar" role="toolbar" aria-label={T.toolbar}>
          <button className="button ghost" onClick={insertFromPdf} disabled={Boolean(busy)} title={T.insertHint}><Icon name="add" size={16} />{T.insert}</button>
          <button className="button ghost" onClick={insertBlank} disabled={!items.length} title={T.blankHint}>{T.blank}</button>
          <span className="pm-sep" />
          <button className="reader-tool" onClick={() => rotate(-90)} disabled={!selected.size} title={T.left} aria-label={T.left}><Icon name="rotate_right" className="flip-x" /></button>
          <button className="reader-tool" onClick={() => rotate(90)} disabled={!selected.size} title={T.right} aria-label={T.right}><Icon name="rotate_right" /></button>
          <button className="reader-tool" onClick={duplicate} disabled={!selected.size} title={T.copy} aria-label={T.copy}><Icon name="content_copy" /></button>
          <button className="reader-tool" onClick={remove} disabled={!selected.size} title={T.remove} aria-label={T.remove}><Icon name="delete" /></button>
          <button className="reader-tool" onClick={undo} disabled={!past.length} title={T.undo} aria-label={T.undo}><Icon name="undo" /></button>
          <button className="reader-tool" onClick={redo} disabled={!future.length} title={T.redo} aria-label={T.redo}><Icon name="redo" /></button>
          <span className="reader-grow" />
          <span className="pm-count" title={T.tips}>{T.count(items.length, sourceCount, selected.size)}</span>
          <div className="pm-size" title={T.size}><Slider label={T.size} bare value={thumbSize} min={96} max={220} onChange={setThumbSize} /></div>
          <button className="text-link" onClick={() => setAdvancedOpen(!advancedOpen)} aria-expanded={advancedOpen} disabled={!items.length}>{T.bySpec}</button>
          <button className="text-link" onClick={() => setSelected(allPicked ? new Set() : new Set(items.map((item) => item.key)))} disabled={!items.length}>{allPicked ? T.none : T.all}</button>
          <button className="text-link" onClick={clearAll} disabled={!items.length}>{T.clear}</button>
        </div>
      ) : null}
      {advancedOpen && items.length ? (
        <form className="pm-spec" onSubmit={(event) => { event.preventDefault(); applySpec(); }}>
          <label className="field"><span>{T.spec}</span><input value={spec} onChange={(event) => setSpec(event.currentTarget.value)} placeholder={T.specHint} autoFocus /><small>{T.specNote}</small></label>
          <label className="field"><span>{T.rotate}</span><select value={specRotate} onChange={(event) => setSpecRotate(Number(event.currentTarget.value))}><option value={0}>{T.rotateNone}</option><option value={90}>{T.rotateRight}</option><option value={180}>{T.rotateHalf}</option><option value={270}>{T.rotateLeft}</option></select></label>
          <button className="button ghost">{T.apply}</button>
        </form>
      ) : null}

      {items.length === 0 && !loading ? (
        <div className="tool-files"><ToolDrop ref={dropRef} tool={ORGANIZE} big onPick={() => void appendPdf()} /></div>
      ) : (
        <div className="pm-grid" ref={gridRef} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize + 20}px, 1fr))` }} onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(new Set()); }}>
          {items.map((item, index) => (
            <div key={item.key} data-index={index} className={`page-cell${selected.has(item.key) ? " selected" : ""}${dragKeys.has(item.key) ? " dragging" : ""}${drag?.target === index ? " drop-before" : ""}${drag?.target === items.length && index === items.length - 1 ? " drop-after" : ""}`}
              onPointerDown={(event) => onPointerDown(event, item.key)} onClick={(event) => clickItem(event, item.key)}>
              <PageThumb item={item} source={item.kind === "page" ? sources[item.source] : undefined} size={thumbSize} />
              <div className="page-cell-meta"><b>{index + 1}</b>{pageOrigin(item, index)}</div>
              <div className="page-cell-actions">
                <button onClick={(event) => { event.stopPropagation(); commit((list) => list.map((entry) => entry.key === item.key ? { ...entry, rotate: (entry.rotate + 90) % 360 } : entry)); }} title={T.turnOne} aria-label={T.turnOne}><Icon name="rotate_right" size={15} /></button>
                <button onClick={(event) => { event.stopPropagation(); commit((list) => list.filter((entry) => entry.key !== item.key)); setSelected((set) => { const next = new Set(set); next.delete(item.key); return next; }); }} title={T.removeOne} aria-label={T.removeOne}><Icon name="close" size={15} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      <footer className="run-dock">
        <span className={`run-hint${!busy && message?.kind === "error" ? " bad" : ""}`} role="status" title={busy || message?.text}>{busy || message?.text || T.safe}</span>
        <button className="button ghost" onClick={() => runSave(selectedItems, "选中页")} disabled={!selectedItems.length || Boolean(busy)}>{T.exportPicked}</button>
        <button className="button primary" onClick={() => runSave(items, "整理")} disabled={!items.length || Boolean(busy)}>{T.save}</button>
      </footer>

      {drag ? <div className="pm-drag-ghost" style={{ left: drag.x + 14, top: drag.y + 14 }}>{T.moving(drag.keys.length)}</div> : null}
      {passwordDialog}
    </div>
  );
}

const thumbCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<{ url: string; width: number; height: number }>>>();

function PageThumb({ item, source, size }: { item: PageItem; source?: Source; size: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ url: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (item.kind !== "page" || !source) return;
    const element = ref.current;
    if (!element) return;
    let alive = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      let cache = thumbCache.get(source.doc);
      if (!cache) { cache = new Map(); thumbCache.set(source.doc, cache); }
      let promise = cache.get(item.page);
      if (!promise) {
        promise = thumbQueue.run(() => renderThumbnail(source.doc, item.page + 1, 200));
        cache.set(item.page, promise);
      }
      promise.then((value) => {
        source.sizes.set(item.page, { width: value.width, height: value.height });
        if (alive) setThumb(value);
      }).catch(() => cache?.delete(item.page));
    }, { rootMargin: "400px 0px" });
    observer.observe(element);
    return () => { alive = false; observer.disconnect(); };
  }, [item, source]);

  const quarter = item.rotate % 180 !== 0;
  const natural = item.kind === "blank" ? { width: item.width, height: item.height } : thumb ?? A4;
  // 旋转 90/270 时宽高互换，按旋转后的外框缩放到格子内
  const boxWidth = quarter ? natural.height : natural.width;
  const boxHeight = quarter ? natural.width : natural.height;
  const fit = Math.min(size / boxWidth, size / boxHeight);
  const style = { width: natural.width * fit, height: natural.height * fit, transform: `rotate(${item.rotate}deg)` };
  return (
    <div className="page-thumb" ref={ref} style={{ width: size, height: size }}>
      {item.kind === "blank" ? <div className="page-paper blank" style={style}><span>{T.blankPage}</span></div>
        : <div className="page-paper" style={style}>{thumb ? <img src={thumb.url} alt="" draggable={false} /> : <i className="page-loading" />}</div>}
      {item.rotate ? <em className="page-rotate-badge">{item.rotate}°</em> : null}
    </div>
  );
}
