import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PasswordRequest } from "./pdfjs";
import { Layer } from "../components/Layer";
import { PASSWORD_TEXT as T } from "../text/dialogs";
type Pending = { id: number; fileName: string; reason: "need" | "incorrect"; resolve: (value: string | null) => void };

/** 加密 PDF 的密码输入框。返回 [对话框元素, 生成 PasswordRequest 的函数]。 */
export function usePasswordDialog(): [ReactNode, (fileName: string) => PasswordRequest] {
  const [pending, setPending] = useState<Pending | null>(null);
  const request = (fileName: string): PasswordRequest => (reason) => new Promise((resolve) => setPending({ id: Date.now() + Math.random(), fileName, reason, resolve }));
  const element = pending ? <PasswordDialog key={pending.id} pending={pending} onDone={() => setPending(null)} /> : null;
  return [element, request];
}

function PasswordDialog({ pending, onDone }: { pending: Pending; onDone: () => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const finish = (result: string | null) => { onDone(); pending.resolve(result); };
  return (
    <Layer className="reader-modal-layer" onMouseDown={(event) => { if (event.currentTarget === event.target) finish(null); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); finish(null); } }}>
      <form className="reader-modal" onSubmit={(event) => { event.preventDefault(); finish(value); }}>
        <b>{T.title(pending.fileName)}</b>
        {pending.reason === "incorrect" ? <p className="error-text">{T.wrong}</p> : null}
        <input ref={input} type="password" value={value} onChange={(event) => setValue(event.currentTarget.value)} placeholder={T.hint} aria-label={T.hint} />
        <small>{T.note}</small>
        <div><button type="button" className="button ghost small" onClick={() => finish(null)}>{T.cancel}</button><button type="submit" className="button primary small" disabled={!value}>{T.open}</button></div>
      </form>
    </Layer>
  );
}
