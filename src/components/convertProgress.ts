// 转换任务的阶段 / 页进度事件与取消（v0.7.1 §13 第 1、5 项）。
// 后端：调用转换命令时传 `jobId`（字符串），运行期间收到 Tauri 事件 `convert-progress`；
// 取消调用 `cancel_conversion`，被取消的命令以错误字符串 "CANCELLED" 结束（不完整输出已删除）。
// 支持 jobId 的命令：files_to_pdf、pdf_to_word、ocr_document、pdf_to_excel、pdf_to_ppt、pdf_to_images、
// pdf_to_text、compress_pdf、split_pdf、stamp_pdf、encrypt_pdf、decrypt_pdf。
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ConvertStage =
  | "office-start"   // 正在启动 Word / PowerPoint / Excel / WPS / LibreOffice（首次启动 15–50 秒）
  | "office-convert" // Office 已启动，正在打开并导出
  | "ocr-load"       // 正在加载 OCR 模型
  | "page"           // 逐页处理（page / total 有值）
  | "writing"        // 正在保存结果
  | "print"          // WebView2 打印成 PDF
  | "merge"          // 多文件合并
  | "file";          // 多文件转 PDF：开始第 fileIndex 个文件

export type ConvertProgress = {
  jobId: string;
  stage: ConvertStage | string;
  /** 直接显示的中文阶段文字，如“正在启动 Word…”“正在识别 3/200 页” */
  label: string;
  /** 补充说明，如“Word 首次启动可能需要 15–50 秒，请稍候” */
  hint?: string;
  page?: number;
  total?: number;
  /** 0–100，整个任务的进度；没有时保持原来的估算进度 */
  percent?: number;
  fileIndex?: number;
  fileCount?: number;
};

export const CANCELLED = "CANCELLED";

export function isCancelled(error: unknown) {
  return String(error).trim() === CANCELLED;
}

export function listenConvertProgress(handler: (event: ConvertProgress) => void): Promise<UnlistenFn> {
  return listen<ConvertProgress>("convert-progress", (event) => handler(event.payload));
}

/** 请求取消；任务不存在（已结束）时返回 false。 */
export function cancelConversion(jobId: string): Promise<boolean> {
  return invoke<boolean>("cancel_conversion", { jobId }).catch(() => false);
}
