import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PasswordRequest } from "./pdfjs";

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
    <div className="reader-modal-layer" onMouseDown={(event) => { if (event.currentTarget === event.target) finish(null); }}>
      <form className="reader-modal" onSubmit={(event) => { event.preventDefault(); finish(value); }}>
        <b>此 PDF 已加密</b>
        <p>{pending.fileName}</p>
        {pending.reason === "incorrect" ? <p className="error-text">密码不正确，请重新输入。</p> : null}
        <input ref={input} type="password" value={value} onChange={(event) => setValue(event.currentTarget.value)} placeholder="请输入打开密码" aria-label="PDF 密码" />
        <small>密码只用于本机解密，不会保存。</small>
        <div><button type="button" className="button ghost small" onClick={() => finish(null)}>取消</button><button type="submit" className="button primary small" disabled={!value}>打开</button></div>
      </form>
    </div>
  );
}
