// 文档外壳：模式按钮行 + 内容区 + 状态栏。
// 模式按钮是一个数组。v0.7.4 起“标注”并入“编辑”（编辑里分“改内容”“标注”两组）。
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "../icons/Icon";

export type DocMode = "read" | "pages" | "edit" | "convert";

export const DOC_MODES: { id: DocMode; label: string; icon: string; hint: string }[] = [
  { id: "read", label: "阅读", icon: "chrome_reader_mode", hint: "阅读、查找" },
  { id: "pages", label: "页面", icon: "grid_view", hint: "排序、旋转、删除页面" },
  { id: "edit", label: "编辑", icon: "edit", hint: "改文字、图片、形状，标注与签名（另存为新文件）" },
  { id: "convert", label: "转换", icon: "swap_horiz", hint: "把当前文档转为其他格式" },
];


// v0.7.1：文档标签页移到窗口顶栏（shell/TitleBar.tsx），这里只剩模式行、内容区和状态栏。
type Props = {
  active: string | null;
  mode: DocMode;
  onMode: (mode: DocMode) => void;
  status: ReactNode;
  children: ReactNode;
  /** 模式按钮行右侧的工具位，阅读器把工具栏放进来。 */
  toolsRef?: (element: HTMLDivElement | null) => void;
};

/** 当前模式的底色，切换时滑到新按钮。 */
function ModePill({ mode }: { mode: DocMode }) {
  const pill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const bar = pill.current?.parentElement;
    if (!pill.current || !bar) return;
    const place = () => {
      const button = bar.querySelector<HTMLElement>(".doc-mode.active");
      if (!button || !pill.current) return;
      pill.current.style.left = `${button.offsetLeft}px`;
      pill.current.style.width = `${button.offsetWidth}px`;
    };
    place();
    const watch = new ResizeObserver(place);
    bar.querySelectorAll(".doc-mode").forEach((button) => watch.observe(button));
    return () => watch.disconnect();
  }, [mode]);
  return <span ref={pill} className="doc-mode-pill" aria-hidden="true" />;
}

export function DocShell({ active, mode, onMode, status, children, toolsRef }: Props) {
  // 没打开文件时不摆模式按钮和状态栏，整块留给空页
  if (!active) return <div className="doc-shell"><div className="doc-body">{children}</div></div>;
  return (
    <div className="doc-shell">
      <div className="doc-modes" role="toolbar" aria-label="文档模式">
        <ModePill mode={mode} />
        {DOC_MODES.map((item) => (
          <button key={item.id} className={item.id === mode ? "doc-mode active" : "doc-mode"} aria-pressed={item.id === mode} onClick={() => onMode(item.id)} title={item.hint}>
            <Icon name={item.icon} size={16} />{item.label}
          </button>
        ))}
        <span className="doc-modes-sep" />
        <div className="doc-mode-tools" ref={toolsRef} />
      </div>
      <div className="doc-body">{children}</div>
      <footer className="doc-status">
        {status}
        <span className="doc-status-grow" />
        <span className="doc-status-local"><Icon name="lock" size={13} />本地处理，不联网</span>
      </footer>
    </div>
  );
}
