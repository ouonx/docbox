// 逐文件工具的共用定义与调用（v0.7.1 第 14 项从 App.tsx 抽出）：工具页批量队列与文档界面“转换”右栏共用同一套参数和命令。
import { invoke } from "@tauri-apps/api/core";
import type { ToolId } from "../product";
import { normalizeNotices, type QualityNoticeItem } from "../components/QualityNotice";
import type { StampOptions } from "../stamp/StampSettings";

export type CommandResult = string | { destination: string; notices?: unknown };

/** 命令可能返回结果路径字符串，或 { destination, notices }（v0.7 起转换命令统一返回后者）。 */
export function commandResult(value: CommandResult) {
  return typeof value === "string" ? { output: value, notices: [] as QualityNoticeItem[] } : { output: value.destination, notices: normalizeNotices(value.notices) };
}

export type CompressLevel = "lossless" | "high" | "balanced" | "smallest";
export type CompressReport = { destination: string; inputBytes: number; outputBytes: number; keptOriginal: boolean; imagesRecompressed: number };
export const COMPRESS_LEVELS: { id: CompressLevel; label: string; hint: string }[] = [
  { id: "lossless", label: "无损优化", hint: "不改动图片，只清理冗余并重新压缩数据流；画质完全不变，体积降幅通常较小。" },
  { id: "high", label: "高质量（150 DPI）", hint: "图片最高保留 150 DPI，适合需要打印的文档。" },
  { id: "balanced", label: "均衡（110 DPI，推荐）", hint: "图片最高保留 110 DPI，屏幕阅读清晰，扫描件体积明显下降。" },
  { id: "smallest", label: "最小（72 DPI）", hint: "图片降到 72 DPI 并加大 JPEG 压缩，体积最小；小字可能变模糊，适合传阅预览。" },
];

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export type ConvertResult = { destination: string; notices?: unknown; engines?: { file: string; engine?: string; engineLabel?: string }[] };

/** 逐文件处理的工具：结果文件名 = 原名 + suffix + 扩展名，保存到“保存到”文件夹。其余工具（合并类）只生成一个文件，开始时弹“另存为”。 */
export const PER_FILE: Partial<Record<ToolId, { suffix: string; extension: string; done: string; engine: string }>> = {
  "batch-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "word-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "ppt-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "sheet-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "text-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "html-pdf": { suffix: "", extension: "pdf", done: "已转成 PDF", engine: "" },
  "pdf-word": { suffix: "", extension: "docx", done: "已导出 Word", engine: "内置版式还原" },
  "pdf-excel": { suffix: "_表格", extension: "xlsx", done: "已导出 Excel；请检查低置信度批注和 Raw 表", engine: "内置表格识别" },
  "pdf-ppt": { suffix: "", extension: "pptx", done: "已导出图片型 PPT（元素不可编辑）", engine: "内置渲染" },
  "pdf-text": { suffix: "", extension: "txt", done: "已导出 TXT", engine: "内置文字提取" },
  "pdf-markdown": { suffix: "", extension: "md", done: "已导出 Markdown", engine: "内置文字提取" },
  "pdf-images": { suffix: "_图片", extension: "zip", done: "已导出逐页图片 ZIP", engine: "内置渲染" },
  "ocr-text": { suffix: "_OCR", extension: "txt", done: "OCR 已导出 TXT", engine: "内置 OCR" },
  "ocr-markdown": { suffix: "_OCR", extension: "md", done: "OCR 已导出 Markdown", engine: "内置 OCR" },
  "ocr-word": { suffix: "_OCR", extension: "docx", done: "OCR 已导出 Word", engine: "内置 OCR" },
  "ocr-searchable": { suffix: "_OCR", extension: "pdf", done: "已生成可搜索 PDF", engine: "内置 OCR" },
  "split-pdf": { suffix: "_拆分", extension: "zip", done: "拆分完成", engine: "内置" },
  "compress-pdf": { suffix: "_压缩", extension: "pdf", done: "压缩完成", engine: "内置 PDF 优化" },
  "stamp-pdf": { suffix: "_水印页码", extension: "pdf", done: "水印页码完成", engine: "内置" },
  "encrypt-pdf": { suffix: "_加密", extension: "pdf", done: "已加密", engine: "内置" },
  "decrypt-pdf": { suffix: "_解密", extension: "pdf", done: "已解密", engine: "内置" },
};

/** 设置面板里的只读说明与质量提示（与转换器返回的提示一致）。 */
export const TOOL_NOTES: Partial<Record<ToolId, { notice?: string; ocr?: boolean; scan?: boolean }>> = {
  "pdf-word": { notice: "版式还原是近似结果，多栏和复杂定位可能有偏差。", ocr: true, scan: true },
  "pdf-excel": { notice: "表格按线条和对齐识别，请检查合并单元格和低置信度批注。", ocr: true },
  "pdf-ppt": { notice: "每页生成一张图片幻灯片，元素不能单独编辑。" },
  "ocr-text": { notice: "OCR 可能有错字，低于提醒线的内容会标出来。", ocr: true },
  "ocr-markdown": { notice: "OCR 可能有错字，低于提醒线的内容会标出来。", ocr: true },
  "ocr-word": { notice: "OCR 可能有错字，低于提醒线的内容会标出来。", ocr: true },
  "ocr-searchable": { notice: "隐藏文字层来自 OCR，复制出的文字可能有错字。", ocr: true },
};

export const TO_PDF_TOOLS = new Set<ToolId>(["mixed-pdf", "batch-pdf", "word-pdf", "ppt-pdf", "sheet-pdf"]);

export function engineSuffix(result: ConvertResult, name: string) {
  const engines = result.engines ?? [];
  const own = engines.length === 1 ? engines[0] : engines.find((item) => item.file === name);
  const label = own?.engineLabel;
  return label && own?.engine !== "copy" ? `（${label}）` : "";
}

/** 各工具的设置值（工具页与文档右栏共用同一份）。 */
export type ToolOptions = {
  pagesPerFile: number;
  imageDpi: number;
  ocrConfidence: number;
  stampOptions: StampOptions;
  compressLevel: CompressLevel;
  compressGrayscale: boolean;
  wordMode: "layout" | "text";
  wordOcr: boolean;
  /** OCR 转 TXT / Markdown：把同一段的行合并成段落（默认按原行输出）。 */
  ocrMergeLines: boolean;
  namingRule: string;
  conflictPolicy: "rename" | "overwrite" | "skip";
  /** 加密工具的新密码 / 解密工具的原密码 / 批量共用的打开密码。 */
  password: string;
};

export type PerFileInput = { path: string; name: string; /** 该文件自己的打开密码（已解锁时）。 */ password?: string | null };
export type PerFileOutput = { output: string; notices: QualityNoticeItem[]; detail: string; engine: string };

export function isToPdfTool(toolId: ToolId) {
  return TO_PDF_TOOLS.has(toolId) || toolId === "text-pdf" || toolId === "html-pdf";
}

/** 对单个文件调用对应命令；参数与原来的各工具函数一致。传 jobId 时可收到 convert-progress 事件并可取消。 */
export async function runPerFileTool(toolId: ToolId, input: PerFileInput, destination: string, options: ToolOptions, jobId?: string): Promise<PerFileOutput> {
  const pw = input.password ?? (options.password || null);
  const spec = PER_FILE[toolId];
  if (!spec) throw new Error("此工具不支持逐文件处理");
  if (spec.extension === "pdf" && isToPdfTool(toolId)) {
    const result = await invoke<ConvertResult>("files_to_pdf", { sources: [input.path], destination, jobId });
    const own = (result.engines ?? []).find((item) => item.file === input.name) ?? result.engines?.[0];
    return { output: result.destination, notices: normalizeNotices(result.notices), detail: `已转成 PDF${engineSuffix(result, input.name)}`, engine: own?.engineLabel ?? "内置" };
  }
  if (toolId === "compress-pdf") {
    const report = await invoke<CompressReport>("compress_pdf", { source: input.path, destination, password: pw, level: options.compressLevel, grayscale: options.compressGrayscale, jobId });
    const ratio = report.inputBytes > 0 ? Math.min(99, Math.max(0, Math.round((1 - report.outputBytes / report.inputBytes) * 100))) : 0;
    const detail = report.keptOriginal ? `压缩后没有变小，已保留原文件（${formatBytes(report.inputBytes)}）。可尝试更低档位。` : `压缩完成：${formatBytes(report.inputBytes)} → ${formatBytes(report.outputBytes)}（减少 ${ratio}%）`;
    return { output: report.destination, notices: [], detail, engine: spec.engine };
  }
  const call = (command: string, args: Record<string, unknown>) => invoke<CommandResult>(command, { source: input.path, destination, jobId, ...args }).then(commandResult);
  const { imageDpi, ocrConfidence } = options;
  let result: { output: string; notices: QualityNoticeItem[] };
  switch (toolId) {
    case "pdf-word": result = await call("pdf_to_word", { password: pw, mode: options.wordMode, ocr: options.wordOcr ? "auto" : "off" }); break;
    case "pdf-excel": result = await call("pdf_to_excel", { password: pw, minConfidence: ocrConfidence / 100 }); break;
    case "pdf-ppt": result = await call("pdf_to_ppt", { password: pw, dpi: Math.min(300, Math.max(96, imageDpi)) }); break;
    case "pdf-text": result = await call("pdf_to_text", { format: "text", password: pw }); break;
    case "pdf-markdown": result = await call("pdf_to_text", { format: "markdown", password: pw }); break;
    case "pdf-images": result = await call("pdf_to_images", { dpi: imageDpi, format: "png", password: pw }); break;
    case "ocr-text": result = await call("ocr_document", { format: "text", password: pw, minConfidence: ocrConfidence / 100, mergeLines: options.ocrMergeLines }); break;
    case "ocr-markdown": result = await call("ocr_document", { format: "markdown", password: pw, minConfidence: ocrConfidence / 100, mergeLines: options.ocrMergeLines }); break;
    case "ocr-word": result = await call("ocr_document", { format: "docx", password: pw, minConfidence: ocrConfidence / 100 }); break;
    case "ocr-searchable": result = await call("ocr_document", { format: "searchable-pdf", password: pw, minConfidence: ocrConfidence / 100 }); break;
    case "split-pdf": result = await call("split_pdf", { every: options.pagesPerFile, password: pw }); break;
    case "stamp-pdf": result = await call("stamp_pdf", { options: options.stampOptions, password: pw }); break;
    case "encrypt-pdf": result = await call("encrypt_pdf", { password: options.password }); break;
    case "decrypt-pdf": result = await call("decrypt_pdf", { password: input.password ?? options.password }); break;
    default: throw new Error("此工具不支持逐文件处理");
  }
  return { ...result, detail: spec.done, engine: spec.engine };
}
