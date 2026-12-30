// 一张会演示的纸：显示文件的第一页（PDF、图片）或带文件名的示意纸，并把工具要做的动作先演一遍。
// 动作只由 data-act 控制，样式在 styles/paper.css。
import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../icons/Icon";
import type { ToolId } from "../product";
import { openLocalPdf, renderThumbnail } from "../reader/pdfjs";
import { extension, fileName, isImage, isPdf } from "../tools/formats";
import { HOME_TEXT } from "../text/home";

const IS_TAURI = "__TAURI_INTERNALS__" in window;
const BADGE: Partial<Record<ToolId, string>> = {
  "pdf-word": "W", "pdf-excel": "X", "pdf-ppt": "P", "pdf-text": "T", "pdf-markdown": "M", "pdf-images": "PNG",
  "ocr-text": "T", "ocr-markdown": "M", "ocr-word": "W",
};

export type PaperAct = "" | "to" | "ocr" | "split" | "merge" | "compress" | "read" | "organize" | "stamp" | "encrypt" | "decrypt";

export function paperAct(id: ToolId | null): PaperAct {
  if (!id) return "";
  if (id.startsWith("ocr-")) return "ocr";
  if (id.startsWith("pdf-") || BADGE[id]) return "to";
  const verb = id.split("-")[0];
  return ["split", "merge", "compress", "read", "organize", "stamp", "encrypt", "decrypt"].includes(verb) ? verb as PaperAct : "to";
}

type Picture = { url: string; ratio: number };

/** 第一页的样子。加密、读不出或不是 PDF / 图片时返回 null，由示意纸代替。 */
function useFirstPage(path: string | null): Picture | null {
  const [picture, setPicture] = useState<Picture | null>(null);
  useEffect(() => {
    setPicture(null);
    if (!IS_TAURI || !path) return;
    let alive = true;
    let made: string | null = null;
    if (isImage(path)) {
      const url = convertFileSrc(path);
      const probe = new Image();
      probe.onload = () => { if (alive && probe.naturalWidth) setPicture({ url, ratio: probe.naturalHeight / probe.naturalWidth }); };
      probe.src = url;
    } else if (isPdf(path)) {
      void (async () => {
        let opened: Awaited<ReturnType<typeof openLocalPdf>> | null = null;
        try {
          opened = await openLocalPdf(path, () => Promise.resolve(null));
          const page = await renderThumbnail(opened.doc, 1, 320);
          made = page.url;
          if (alive) setPicture({ url: page.url, ratio: page.height / page.width });
        } catch { /* 用示意纸 */ } finally {
          void opened?.task.destroy();
          if (!alive && made) URL.revokeObjectURL(made);
        }
      })();
    }
    return () => {
      alive = false;
      // 揉纸动画还会用到这张图，晚一点再释放
      const url = made;
      if (url) window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    };
  }, [path]);
  return picture;
}

function PlainPage({ name }: { name: string }) {
  return <span className="paper-plain"><b>{name.replace(/\.[^.]+$/, "")}</b>{[92, 100, 96, 70, 0, 100, 94, 98, 60, 0, 97, 100, 45].map((width, i) => <i key={i} style={{ width: `${width}%` }} />)}</span>;
}

/** sample：path 只是示例名字，不去读文件。 */
export function DemoPaper({ path, tool, sample = false }: { path: string; tool: ToolId | null; sample?: boolean }) {
  const picture = useFirstPage(sample ? null : path);
  const act = paperAct(tool);
  // 动作收回时，标牌上的字不跟着变
  const [badge, setBadge] = useState("PDF");
  useEffect(() => { if (tool) setBadge(BADGE[tool] ?? "PDF"); }, [tool]);
  const ratio = picture ? Math.min(1.5, Math.max(0.5, picture.ratio)) : extension(path).startsWith("ppt") ? 0.5625 : 1.414;
  const face = picture ? <img src={picture.url} alt="" draggable={false} /> : <PlainPage name={fileName(path)} />;
  return (
    <div className={ratio < 1 ? "demo-paper wide" : "demo-paper"} data-act={act} style={{ aspectRatio: `1 / ${ratio}` }} aria-hidden="true">
      <div className="paper-under" />
      <div className="paper-half top">{face}</div>
      <div className="paper-half bottom">{face}</div>
      {isPdf(path) ? null : <span className="paper-kind">{extension(path).toUpperCase()}</span>}
      <span className="paper-mark">{HOME_TEXT.watermark}</span>
      <span className="paper-beam" />
      <span className="paper-lock"><Icon name="lock" size={34} /></span>
      <span className="paper-badge">{badge}</span>
    </div>
  );
}
