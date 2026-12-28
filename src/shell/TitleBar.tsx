// 自定义标题栏：窗口无原生边框（decorations: false），
// 一条深色顶栏放应用图标、首页、文档标签页、查找工具与最小化/最大化/关闭。
// 空白处可拖动（data-tauri-drag-region，双击最大化/还原由 Tauri 处理）；
// 窗口阴影与边缘缩放由 Tauri 对无边框窗口自动提供；悬停最大化按钮时请求 Windows 11 贴靠布局浮层。
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Icon } from "../icons/Icon";

const IS_TAURI = "__TAURI_INTERNALS__" in window;
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

type Props = {
  homeActive: boolean;
  tabs: string[];
  /** 当前文档（只有在文档界面时高亮） */
  active: string | null;
  onHome: () => void;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onOpen: () => void;
  onSearch: () => void;
  /** 关闭窗口前确认（如未保存的标注）；返回 false 取消关闭。Alt+F4 同样经过这里。 */
  beforeClose: () => Promise<boolean>;
};

export function TitleBar({ homeActive, tabs, active, onHome, onSelectTab, onCloseTab, onOpen, onSearch, beforeClose }: Props) {
  const [maximized, setMaximized] = useState(false);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const snapTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!IS_TAURI) return;
    const win = getCurrentWindow();
    let disposed = false;
    const sync = () => void win.isMaximized().then((value) => { if (!disposed) setMaximized(value); }).catch(() => undefined);
    sync();
    const unResize = win.onResized(sync);
    const unClose = win.onCloseRequested(async (event) => {
      if (!(await beforeCloseRef.current())) event.preventDefault();
    });
    return () => {
      disposed = true;
      void unResize.then((off) => off());
      void unClose.then((off) => off());
    };
  }, []);

  const searchRef = useRef(onSearch);
  searchRef.current = onSearch;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") { event.preventDefault(); searchRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const win = IS_TAURI ? getCurrentWindow() : null;
  const clearSnap = () => { if (snapTimer.current !== null) { window.clearTimeout(snapTimer.current); snapTimer.current = null; } };
  // Windows 11：悬停最大化按钮约半秒后显示贴靠布局浮层（与系统标题栏的行为一致）
  const armSnap = () => { clearSnap(); if (IS_TAURI && document.hasFocus()) snapTimer.current = window.setTimeout(() => {
    snapTimer.current = null;
    void invoke("show_snap_layouts").then(() => {
      // 浮层打开后鼠标回到内容区（离开右上角浮层范围）时关闭它，模拟系统标题栏的行为
      const onMove = (event: MouseEvent) => {
        if (event.clientY < 160 && event.clientX > window.innerWidth - 420) return;
        window.removeEventListener("mousemove", onMove);
        void invoke("hide_snap_layouts").catch(() => undefined);
      };
      window.addEventListener("mousemove", onMove);
      window.setTimeout(() => window.removeEventListener("mousemove", onMove), 15000);
    }).catch(() => undefined);
  }, 650); };

  return (
    <header className="titlebar" data-tauri-drag-region>
      <span className="titlebar-brand" data-tauri-drag-region title="DocBox 纸间文档盒"><i className="brand-box" aria-hidden="true" /></span>
      <nav className="titlebar-tabs" role="tablist" aria-label="首页与打开的文档" data-tauri-drag-region>
        <button role="tab" aria-selected={homeActive} className={homeActive ? "titlebar-tab home active" : "titlebar-tab home"} onClick={onHome} title="首页"><Icon name="home" size={16} /><span>首页</span></button>
        {tabs.map((path) => (
          <div key={path} role="tab" aria-selected={path === active} className={path === active ? "titlebar-tab doc active" : "titlebar-tab doc"} title={path}
            onAuxClick={(event) => { if (event.button === 1) onCloseTab(path); }}>
            <button className="titlebar-tab-name" onClick={() => onSelectTab(path)}><Icon name="picture_as_pdf" size={15} /><span>{baseName(path)}</span></button>
            <button className="titlebar-tab-close" onClick={() => onCloseTab(path)} aria-label={`关闭 ${baseName(path)}`} title="关闭"><Icon name="close" size={14} /></button>
          </div>
        ))}
        <button className="titlebar-add" onClick={onOpen} title="打开 PDF" aria-label="打开 PDF"><Icon name="add" size={16} /></button>
      </nav>
      <span className="titlebar-drag" data-tauri-drag-region />
      <button className="titlebar-search" onClick={onSearch} title="查找工具（Ctrl K）"><Icon name="search" size={15} /><span>查找工具</span><kbd>Ctrl K</kbd></button>
      <div className="titlebar-controls">
        <button className="titlebar-control" onClick={() => void win?.minimize()} aria-label="最小化" title="最小化"><span aria-hidden="true">{""}</span></button>
        <button className="titlebar-control" onClick={() => { clearSnap(); void win?.toggleMaximize(); }} onMouseEnter={armSnap} onMouseLeave={clearSnap} aria-label={maximized ? "向下还原" : "最大化"}><span aria-hidden="true">{maximized ? "" : ""}</span></button>
        <button className="titlebar-control close" onClick={() => void win?.close()} aria-label="关闭" title="关闭"><span aria-hidden="true">{""}</span></button>
      </div>
    </header>
  );
}
