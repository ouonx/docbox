// 打印：逐页按 150 DPI 渲染成图片放进只在打印时显示的容器，再调用 WebView2 的 window.print()（系统打印对话框）。
import type { PDFDocumentProxy } from "pdfjs-dist";

const PRINT_DPI = 150;

/** onProgress 返回 false 表示取消。 */
export async function printDocument(doc: PDFDocumentProxy, onProgress: (done: number) => boolean) {
  const root = document.createElement("div");
  root.id = "docbox-print-root";
  const style = document.createElement("style");
  style.textContent = "@page{margin:0}@media print{body>*:not(#docbox-print-root){display:none!important}#docbox-print-root{display:block!important}}#docbox-print-root{display:none}#docbox-print-root div{width:100%;height:100vh;display:flex;align-items:center;justify-content:center;break-after:page;page-break-after:always;overflow:hidden}#docbox-print-root div:last-child{break-after:auto;page-break-after:auto}#docbox-print-root img{max-width:100%;max-height:100%}";
  const urls: string[] = [];
  // 页数多时用 JPEG 控制内存，少量页面用 PNG 保证小字清晰
  const type = doc.numPages > 60 ? "image/jpeg" : "image/png";
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: PRINT_DPI / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport, intent: "print", background: "#ffffff" }).promise;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
      canvas.width = canvas.height = 0;
      page.cleanup();
      if (!blob) throw new Error(`第 ${pageNumber} 页渲染失败`);
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const holder = document.createElement("div");
      const image = document.createElement("img");
      image.src = url;
      holder.appendChild(image);
      root.appendChild(holder);
      if (!onProgress(pageNumber)) return;
    }
    document.head.appendChild(style);
    document.body.appendChild(root);
    await Promise.all(Array.from(root.querySelectorAll("img")).map((image) => image.decode().catch(() => undefined)));
    await new Promise<void>((resolve) => {
      const done = () => { window.removeEventListener("afterprint", done); resolve(); };
      window.addEventListener("afterprint", done);
      // WebView2 的 print() 会阻塞到对话框关闭；若是异步实现则等待 afterprint（最长 10 分钟）
      window.print();
      window.setTimeout(done, 600_000);
    });
  } finally {
    root.remove();
    style.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
