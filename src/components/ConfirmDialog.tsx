// 应用内确认框：替换 @tauri-apps/plugin-dialog 的 confirm。
// 用法与原来一致：`if (!(await confirmDialog("…", { title, kind, okLabel, cancelLabel }))) return;`
// 真正阻断：调用方 await 一个 Promise，用户选择前不会继续；遮罩挡住背后的点击。
// 键盘：Enter 确定（焦点在“取消”上时为取消）、Esc 取消、Tab/Shift+Tab 焦点圈在对话框内，关闭后焦点回到原处。
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ConfirmOptions = { title?: string; kind?: "info" | "warning" | "error"; okLabel?: string; cancelLabel?: string };
type Request = ConfirmOptions & { id: number; message: string; resolve: (ok: boolean) => void };

let pending: Request[] = [];
let notify: (() => void) | null = null;
let nextId = 1;

/** 弹出确认框，返回用户是否点了确定。没有挂载 ConfirmHost 时退回浏览器 confirm（只在开发页面出现）。 */
export function confirmDialog(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (!notify) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => {
    pending = [...pending, { ...options, id: nextId++, message, resolve }];
    notify?.();
  });
}

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** 挂在应用根部一次。多个确认请求依次显示。 */
export function ConfirmHost() {
  const [, setTick] = useState(0);
  useEffect(() => {
    notify = () => setTick((value) => value + 1);
    return () => { notify = null; };
  }, []);
  const current = pending[0];
  if (!current) return null;
  return createPortal(<ConfirmBox key={current.id} request={current} onDone={(ok) => { pending = pending.slice(1); current.resolve(ok); setTick((value) => value + 1); }} />, document.querySelector(".docbox-app") ?? document.body);
}

function ConfirmBox({ request, onDone }: { request: Request; onDone: (ok: boolean) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const kind = request.kind ?? "info";

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // 危险操作默认聚焦“取消”，避免误按 Enter
    (kind === "warning" || kind === "error" ? cancelRef.current : okRef.current)?.focus();
    return () => { previous?.focus?.(); };
  }, [kind]);

  // 按键在 document 捕获阶段处理：即使焦点意外落在对话框外，Esc / Enter / Tab 也有效，且不会传给背后的界面
  const onKeyRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => onKeyRef.current(event);
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, []);
  onKeyRef.current = onKeyDown;

  function onKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onDone(false); return; }
    if (event.key === "Enter") { event.preventDefault(); onDone(document.activeElement !== cancelRef.current); return; }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      (document.activeElement === okRef.current ? cancelRef.current : okRef.current)?.focus();
      return;
    }
    if (event.key !== "Tab") return;
    const items = Array.from(boxRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || !boxRef.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || !boxRef.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
  }

  const title = request.title && request.title !== "DocBox" ? request.title : kind === "warning" ? "请确认" : "DocBox";
  // 点遮罩或正文不关闭；点完把焦点放回按钮（不能在 mousedown 里 preventDefault，否则 WebView2 会失去键盘焦点）
  return (
    <div className="confirm-layer" onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) (boxRef.current?.contains(lastFocus.current) ? lastFocus.current : cancelRef.current)?.focus(); }}>
      <div ref={boxRef} onFocus={(event) => { if ((event.target as HTMLElement).tagName === "BUTTON") lastFocus.current = event.target as HTMLElement; }} className={`confirm-box ${kind}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
        <header>
          <span className="confirm-mark" aria-hidden="true">{kind === "info" ? "i" : "!"}</span>
          <h2 id="confirm-title">{title}</h2>
        </header>
        <p id="confirm-message">{request.message}</p>
        <footer>
          <button ref={cancelRef} className="button ghost" onClick={() => onDone(false)}>{request.cancelLabel ?? "取消"}</button>
          <button ref={okRef} className={kind === "info" ? "button primary" : "button primary confirm-danger"} onClick={() => onDone(true)}>{request.okLabel ?? "确定"}</button>
        </footer>
      </div>
    </div>
  );
}
