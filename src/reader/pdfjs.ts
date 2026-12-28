// PDF.js（pdfjs-dist，Apache-2.0）离线加载：核心库、worker 与阅读组件均由 Vite 打包，资源在 public/pdfjs/。
// 首次打开阅读器或页面管理时才按需加载，不影响应用启动速度。
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

type PdfjsLib = typeof import("pdfjs-dist");
type PdfjsViewer = typeof import("pdfjs-dist/web/pdf_viewer.mjs");

let loader: Promise<{ lib: PdfjsLib; viewer: PdfjsViewer }> | null = null;

export function loadPdfjs() {
  loader ??= (async () => {
    const lib = await import("pdfjs-dist");
    lib.GlobalWorkerOptions.workerSrc = workerUrl;
    // pdf_viewer.mjs 通过 globalThis.pdfjsLib 取核心库，必须先赋值再加载
    (globalThis as unknown as { pdfjsLib: PdfjsLib }).pdfjsLib = lib;
    const viewer = await import("pdfjs-dist/web/pdf_viewer.mjs");
    await import("pdfjs-dist/web/pdf_viewer.css");
    return { lib, viewer };
  })();
  return loader;
}

const ASSET_BASE = `${import.meta.env.BASE_URL}pdfjs/`;

/** 密码请求：reason 1 = 需要密码，2 = 密码错误。返回 null 表示用户取消。 */
export type PasswordRequest = (reason: "need" | "incorrect") => Promise<string | null>;

export type OpenedPdf = { doc: PDFDocumentProxy; password: string | null; task: PDFDocumentLoadingTask };

export class PasswordCancelled extends Error {
  constructor() { super("已取消输入密码"); }
}

/** 打开本机 PDF：asset 协议 URL + 按需分段读取（大文件不一次读入）；不在 asset 范围的路径先由后端临时放行。 */
export async function openLocalPdf(path: string, askPassword: PasswordRequest, initialPassword?: string | null): Promise<OpenedPdf> {
  const { lib } = await loadPdfjs();
  await invoke("allow_reader_file", { path }).catch(() => undefined);
  let password: string | null = initialPassword ?? null;
  let cancelled = false;
  const task = lib.getDocument({
    url: convertFileSrc(path),
    password: password ?? undefined,
    cMapUrl: `${ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSET_BASE}standard_fonts/`,
    wasmUrl: `${ASSET_BASE}wasm/`,
    iccUrl: `${ASSET_BASE}iccs/`,
    disableAutoFetch: true,
    rangeChunkSize: 1 << 18,
  });
  task.onPassword = (update: (value: string) => void, reason: number) => {
    askPassword(reason === lib.PasswordResponses.INCORRECT_PASSWORD ? "incorrect" : "need").then((value) => {
      if (value === null) {
        cancelled = true;
        void task.destroy();
        return;
      }
      password = value;
      update(value);
    });
  };
  try {
    const doc = await task.promise;
    return { doc, password, task };
  } catch (error) {
    if (cancelled) throw new PasswordCancelled();
    throw error;
  }
}

/** 渲染单页缩略图为 object URL（调用方负责 revoke）。rotation 为页面自身旋转之外的叠加角度，缩略图通常用 CSS 旋转，这里传 0。 */
export async function renderThumbnail(doc: PDFDocumentProxy, pageNumber: number, targetWidth: number): Promise<{ url: string; width: number; height: number }> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = (targetWidth * Math.min(2, window.devicePixelRatio || 1)) / base.width;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await page.render({ canvas, viewport, background: "#ffffff" }).promise;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  canvas.width = canvas.height = 0;
  page.cleanup();
  if (!blob) throw new Error("缩略图生成失败");
  return { url: URL.createObjectURL(blob), width: base.width, height: base.height };
}

/** 简单的并发队列，避免缩略图同时渲染过多页面占满内存与 CPU。 */
export class RenderQueue {
  private running = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly limit = 3) {}
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running += 1;
    try {
      return await job();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }
}
