// 批量队列的加密文件密码（v0.7.1 §13 第 6 项）：输入一次密码，可选“对本批所有加密文件使用此密码”。
// 密码只保存在内存中的任务对象里（App 写本机存储时已去掉 password 字段），不写日志、不进历史。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openLocalPdf } from "../reader/pdfjs";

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
    <div className="reader-modal-layer" onMouseDown={(event) => { if (event.currentTarget === event.target) finish(null); }} onKeyDown={(event) => { if (event.key === "Escape") finish(null); }}>
      <form className="reader-modal" onSubmit={(event) => { event.preventDefault(); if (value) finish({ password: value, applyAll: pending.others > 0 && applyAll }); }}>
        <b>此 PDF 已加密</b>
        <p>{pending.fileName}</p>
        {pending.incorrect ? <p className="error-text">密码不正确，请重新输入。</p> : null}
        <input ref={input} type="password" value={value} onChange={(event) => setValue(event.currentTarget.value)} placeholder="请输入打开密码" aria-label="PDF 密码" />
        {pending.others > 0 ? (
          <label className="batch-password-all">
            <input type="checkbox" checked={applyAll} onChange={(event) => setApplyAll(event.currentTarget.checked)} />
            <span>对本批所有加密文件使用此密码（另有 {pending.others} 个）</span>
          </label>
        ) : null}
        <small>密码只在本次运行的内存中使用，不会保存或写入记录。</small>
        <div><button type="button" className="button ghost small" onClick={() => finish(null)}>取消</button><button type="submit" className="button primary small" disabled={!value}>确定</button></div>
      </form>
    </div>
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
