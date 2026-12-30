// 批量队列的加密文件密码：输入一次密码，可选“对本批所有加密文件使用此密码”。
// 密码只保存在内存中的任务对象里（App 写本机存储时已去掉 password 字段），不写日志、不进历史。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openLocalPdf } from "../reader/pdfjs";
import { Layer } from "./Layer";
import { PASSWORD_TEXT as T } from "../text/dialogs";
export type BatchPasswordAnswer = { password: string; applyAll: boolean };
type Ask = { fileName: string; others: number; incorrect: boolean };
type Pending = Ask & { id: number; resolve: (value: BatchPasswordAnswer | null) => void };

export function useBatchPasswordDialog(): [ReactNode, (ask: Ask) => Promise<BatchPasswordAnswer | null>] {
  const [pending, setPending] = useState<Pending | null>(null);
  const request = (ask: Ask) => new Promise<BatchPasswordAnswer | null>((resolve) => setPending({ ...ask, id: Date.now() + Math.random(), resolve }));
  const element = pending ? <BatchPasswordDialog key={pending.id} pending={pending} onDone={() => setPending(null)} /> : null;
  return [element, request];
}

const APPLY_ALL_DEFAULT = true;

function BatchPasswordDialog({ pending, onDone }: { pending: Pending; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [applyAll, setApplyAll] = useState(APPLY_ALL_DEFAULT);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const finish = (result: BatchPasswordAnswer | null) => { onDone(); pending.resolve(result); };
  return (
    <Layer className="reader-modal-layer" onMouseDown={(event) => { if (event.currentTarget === event.target) finish(null); }} onKeyDown={(event) => { if (event.key === "Escape") finish(null); }}>
      <form className="reader-modal" onSubmit={(event) => { event.preventDefault(); if (value) finish({ password: value, applyAll: pending.others > 0 && applyAll }); }}>
        <b>{T.title(pending.fileName)}</b>
        {pending.incorrect ? <p className="error-text">{T.wrong}</p> : null}
        <input ref={input} type="password" value={value} onChange={(event) => setValue(event.currentTarget.value)} placeholder={T.hint} aria-label={T.hint} />
        {pending.others > 0 ? (
          <label className="batch-password-all">
            <input type="checkbox" checked={applyAll} onChange={(event) => setApplyAll(event.currentTarget.checked)} />
            <span>{T.all(pending.others)}</span>
          </label>
        ) : null}
        <small>{T.note}</small>
        <div><button type="button" className="button ghost small" onClick={() => finish(null)}>{T.cancel}</button><button type="submit" className="button primary small" disabled={!value}>{T.ok}</button></div>
      </form>
    </Layer>
  );
}

/** 用给定密码尝试打开 PDF：成功返回页数，密码不对或无法打开返回 null（不弹任何对话框）。 */
export async function tryPdfPassword(path: string, password: string): Promise<number | null> {
  let opened: Awaited<ReturnType<typeof openLocalPdf>> | null = null;
  try {
    opened = await openLocalPdf(path, () => Promise.resolve(null), password);
    return opened.doc.numPages;
  } catch {
    return null;
  } finally {
    void opened?.task.destroy();
  }
}
