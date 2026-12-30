// 每个工具接受哪些文件。首页、工具页和拖放共用这一份判断。
import { TOOLS, type ToolId } from "../product";

export const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]);
const OFFICE_EXTENSIONS = ["doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "html", "htm"];
export const TO_PDF_EXTENSIONS = new Set(["pdf", "txt", "md", "markdown", ...IMAGE_EXTENSIONS, ...OFFICE_EXTENSIONS]);

export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
export const extension = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";
export const isImage = (path: string) => IMAGE_EXTENSIONS.has(extension(path));
export const isPdf = (path: string) => extension(path) === "pdf";

export function toolMatchesPath(toolId: ToolId, path: string) {
  const suffix = extension(path);
  if (["mixed-pdf", "batch-pdf"].includes(toolId)) return TO_PDF_EXTENSIONS.has(suffix);
  if (toolId === "word-pdf") return ["doc", "docx"].includes(suffix);
  if (toolId === "ppt-pdf") return ["ppt", "pptx"].includes(suffix);
  if (toolId === "sheet-pdf") return ["xls", "xlsx", "csv"].includes(suffix);
  if (toolId === "text-pdf") return ["txt", "md", "markdown"].includes(suffix);
  if (toolId === "html-pdf") return ["html", "htm"].includes(suffix);
  if (["images-pdf", "scan-pdf"].includes(toolId)) return isImage(path);
  if (toolId.startsWith("ocr-")) return isPdf(path) || isImage(path);
  return isPdf(path);
}

/** 这几个文件放在一起时，工具有没有用。比 toolMatchesPath 严一点：PDF 再转成 PDF、单个文件走批量都没有意义。 */
export function toolFitsFiles(toolId: ToolId, paths: string[]) {
  if (paths.length === 0 || !paths.every((path) => toolMatchesPath(toolId, path))) return false;
  if (toolId === "mixed-pdf") return !paths.every(isPdf);
  if (toolId === "batch-pdf") return paths.length > 1 && !paths.some(isPdf);
  return true;
}

export const anyToolFits = (paths: string[]) => TOOLS.some((tool) => toolFitsFiles(tool.id, paths));
