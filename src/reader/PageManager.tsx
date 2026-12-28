// v0.7 P1 可视化页面管理：缩略图网格。前端只维护“页清单”，保存时一次交给后端 compose_pdf（pypdf）生成。
import { Icon } from "../icons/Icon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openLocalPdf, PasswordCancelled, renderThumbnail, RenderQueue } from "./pdfjs";
import { usePasswordDialog } from "./PasswordDialog";
import { parsePageSpec } from "./pageSpec";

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
  registerDrop: (handler: ((paths: string[]) => void) | null) => void;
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
  const addPdfs = useCallback(async (paths: string[], index?: number) => {
    const pdfs = paths.filter((path) => path.toLowerCase().endsWith(".pdf"));
    if (pdfs.length === 0) { if (paths.length) setMessage({ kind: "error", text: "只能加入 PDF 文件。" }); return; }
    const added: PageItem[] = [];
    const errors: string[] = [];
    for (const path of pdfs) {
      const name = path.split(/[\\/]/).pop() || path;
      setBusy(`正在读取 ${name}…`);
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
        errors.push(error instanceof PasswordCancelled ? `${name}：未输入密码` : `${name}：${(error as Error)?.message ?? String(error)}`);
      }
    }
    setBusy("");
    if (added.length) {
      commit((current) => {
        const at = index === undefined ? current.length : Math.min(Math.max(index, 0), current.length);
        return [...current.slice(0, at), ...added, ...current.slice(at)];
      });
      setSelected(new Set(added.map((item) => item.key)));
    }
    setMessage(errors.length ? { kind: "error", text: `部分文件未能加入：${errors.join("；")}` } : added.length ? { kind: "info", text: `已加入 ${added.length} 页。` } : null);
  }, [commit, requestPassword]);

  const addRef = useRef(addPdfs);
  addRef.current = addPdfs;
  useEffect(() => {
    registerDrop((paths) => void addRef.current(paths));
    return () => registerDrop(null);
  }, [registerDrop]);
  // 只在打开页面管理时载入一次队列中已有的 PDF（之后保存产生的任务不再回灌到网格）
  const initialRef = useRef(initialPaths);
  useEffect(() => {
    const paths = initialRef.current;
    initialRef.current = undefined;
    if (paths?.length) void addRef.current(paths);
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
      setMessage({ kind: "info", text: `已按表达式整理为 ${next.length} 页，可继续调整或撤销。` });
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
    setBusy("正在生成 PDF…");
    setMessage(null);
    try {
      const output = await save(toRequest(list), `${base}_${suffix}.pdf`, list.length);
      if (output) setMessage({ kind: "info", text: `已保存 ${list.length} 页：${output}` });
    } catch (error) {
      setMessage({ kind: "error", text: `保存失败：${String(error)}` });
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
    const scroller = document.querySelector<HTMLElement>(".main-content");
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
  const sourceCount = new Set(items.flatMap((item) => item.kind === "page" ? [item.source] : [])).size;

  return (
    <div className="page-manager" ref={rootRef} tabIndex={-1}>
      <div className="pm-toolbar" role="toolbar" aria-label="页面管理工具栏">
        <div className="pm-group">
          <button className="button primary small" onClick={appendPdf} disabled={Boolean(busy)}>＋ 添加 PDF</button>
          <button className="button ghost small" onClick={insertFromPdf} disabled={Boolean(busy) || !items.length} title="把其他 PDF 的页面插到选中页之后">从其他 PDF 插入</button>
          <button className="button ghost small" onClick={insertBlank} disabled={!items.length} title="在选中页之后插入空白页（尺寸同相邻页）">插入空白页</button>
        </div>
        <div className="pm-group">
          <button className="pm-tool" onClick={() => rotate(-90)} disabled={!selected.size} title="向左旋转 90°"><Icon name="rotate_right" className="flip-x" /></button>
          <button className="pm-tool" onClick={() => rotate(90)} disabled={!selected.size} title="向右旋转 90°"><Icon name="rotate_right" /></button>
          <button className="pm-tool" onClick={duplicate} disabled={!selected.size} title="复制选中页"><Icon name="content_copy" /></button>
          <button className="pm-tool danger" onClick={remove} disabled={!selected.size} title="删除选中页（Delete）"><Icon name="delete" /></button>
          <span className="pm-sep" />
          <button className="pm-tool" onClick={undo} disabled={!past.length} title="撤销（Ctrl Z）"><Icon name="undo" /></button>
          <button className="pm-tool" onClick={redo} disabled={!future.length} title="重做（Ctrl Y）"><Icon name="redo" /></button>
        </div>
        <div className="pm-group pm-right">
          <label className="pm-size" title="缩略图大小"><span>大小</span><input type="range" min="96" max="220" value={thumbSize} onChange={(event) => setThumbSize(Number(event.currentTarget.value))} /></label>
          <button className="button ghost small" onClick={() => setSelected(new Set(items.map((item) => item.key)))} disabled={!items.length}>全选</button>
          <button className="button ghost small" onClick={clearAll} disabled={!items.length}>清空</button>
        </div>
      </div>

      <div className="pm-status">
        <span>{items.length ? `共 ${items.length} 页${sourceCount > 1 ? ` · 来自 ${sourceCount} 个 PDF` : ""}${selected.size ? ` · 已选 ${selected.size} 页` : ""}` : "添加一个或多个 PDF，所有页面会排在同一个网格里，可以拖动排序、合并。"}</span>
        <small>单击选择 · Ctrl 多选 · Shift 连选 · 拖动排序 · Delete 删除 · Ctrl Z 撤销</small>
      </div>
      {busy ? <p className="pm-message info">{busy}</p> : message ? <p className={`pm-message ${message.kind}`}>{message.text}</p> : null}

      {items.length === 0 ? (
        <button className="drop-zone pm-empty" onClick={appendPdf} disabled={Boolean(busy)}><span>＋</span><div><b>点击添加 PDF，或把一个或多个 PDF 拖到这里</b><small>多个 PDF 会合并到同一网格，可自由重排后保存为一个新文件</small></div></button>
      ) : (
        <div className="pm-grid" ref={gridRef} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize + 20}px, 1fr))` }} onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(new Set()); }}>
          {items.map((item, index) => (
            <div key={item.key} data-index={index} className={`page-cell${selected.has(item.key) ? " selected" : ""}${dragKeys.has(item.key) ? " dragging" : ""}${drag?.target === index ? " drop-before" : ""}${drag?.target === items.length && index === items.length - 1 ? " drop-after" : ""}`}
              onPointerDown={(event) => onPointerDown(event, item.key)} onClick={(event) => clickItem(event, item.key)}>
              <PageThumb item={item} source={item.kind === "page" ? sources[item.source] : undefined} size={thumbSize} />
              <div className="page-cell-meta"><b>{index + 1}</b><small title={item.kind === "page" ? sources[item.source]?.name : "空白页"}>{item.kind === "page" ? `${sourceCount > 1 ? `${sources[item.source]?.name.replace(/\.pdf$/i, "")} · ` : ""}原第 ${item.page + 1} 页` : "空白页"}</small></div>
              <div className="page-cell-actions">
                <button onClick={(event) => { event.stopPropagation(); commit((list) => list.map((entry) => entry.key === item.key ? { ...entry, rotate: (entry.rotate + 90) % 360 } : entry)); }} title="旋转 90°"><Icon name="rotate_right" size={15} /></button>
                <button onClick={(event) => { event.stopPropagation(); commit((list) => list.filter((entry) => entry.key !== item.key)); setSelected((set) => { const next = new Set(set); next.delete(item.key); return next; }); }} title="删除此页"><Icon name="close" size={15} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      <details className="pm-advanced" open={advancedOpen} onToggle={(event) => setAdvancedOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary>高级：用页码表达式整理</summary>
        <div>
          <label className="field"><span>页码范围与顺序（按当前网格顺序编号）</span><input value={spec} onChange={(event) => setSpec(event.currentTarget.value)} placeholder="例如：3,1,2,5-8；倒序 8-1" /><small>省略的页码会被删除；留空表示全部。应用后可继续拖动调整，也可撤销。</small></label>
          <label className="field"><span>统一旋转</span><select value={specRotate} onChange={(event) => setSpecRotate(Number(event.currentTarget.value))}><option value={0}>不旋转</option><option value={90}>顺时针 90°</option><option value={180}>旋转 180°</option><option value={270}>顺时针 270°</option></select></label>
          <button className="button ghost small" onClick={applySpec} disabled={!items.length}>应用到网格</button>
        </div>
      </details>

      <footer className="run-dock pm-dock">
        <div className="run-status"><div className="next-step-copy"><span>保存</span><b>{items.length ? `将生成 ${items.length} 页的新 PDF` : "还没有页面"}</b><p>原文件不会被修改；加密的源文件会用已输入的密码读取，生成的新文件不加密。</p></div></div>
        <div className="run-actions">
          <button className="button ghost" onClick={() => runSave(selectedItems, "选中页")} disabled={!selectedItems.length || Boolean(busy)}>导出选中页（{selectedItems.length}）</button>
          <button className="button run-button" onClick={() => runSave(items, "整理")} disabled={!items.length || Boolean(busy)}><span>→</span>保存为新 PDF</button>
        </div>
      </footer>

      {drag ? <div className="pm-drag-ghost" style={{ left: drag.x + 14, top: drag.y + 14 }}>移动 {drag.keys.length} 页</div> : null}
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
      {item.kind === "blank" ? <div className="page-paper blank" style={style}><span>空白页</span></div>
        : <div className="page-paper" style={style}>{thumb ? <img src={thumb.url} alt="" draggable={false} /> : <i className="page-loading" />}</div>}
      {item.rotate ? <em className="page-rotate-badge">{item.rotate}°</em> : null}
    </div>
  );
}
