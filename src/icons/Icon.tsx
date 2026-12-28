// Material Symbols Outlined（Apache-2.0，见 LICENSE-material-symbols.txt）。
// 只打包 src/icons/material/ 里的 SVG；新增图标时把 SVG 放进该目录即可。
import type { ToolDefinition, ToolId } from "../product";

const RAW = import.meta.glob("./material/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const SVG: Record<string, string> = {};
for (const [path, svg] of Object.entries(RAW)) {
  const name = path.slice("./material/".length, -".svg".length);
  // 只保留 <svg> 内部，外层由组件输出，便于统一尺寸
  SVG[name] = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
}

export type IconName = string;

export function Icon({ name, size = 18, className, title }: { name: IconName; size?: number; className?: string; title?: string }) {
  const body = SVG[name];
  return (
    <svg
      className={className ? `db-icon ${className}` : "db-icon"}
      width={size}
      height={size}
      viewBox="0 -960 960 960"
      fill="currentColor"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      dangerouslySetInnerHTML={{ __html: (title ? `<title>${title}</title>` : "") + (body ?? "") }}
    />
  );
}

export const TOOL_ICONS: Record<ToolId, IconName> = {
  "mixed-pdf": "picture_as_pdf",
  "batch-pdf": "folder_open",
  "word-pdf": "description",
  "ppt-pdf": "slideshow",
  "sheet-pdf": "table",
  "text-pdf": "notes",
  "html-pdf": "file_export",
  "images-pdf": "image",
  "scan-pdf": "document_scanner",
  "pdf-word": "description",
  "pdf-excel": "table",
  "pdf-ppt": "slideshow",
  "pdf-text": "notes",
  "pdf-markdown": "title",
  "pdf-images": "image",
  "ocr-text": "notes",
  "ocr-markdown": "title",
  "ocr-word": "description",
  "ocr-searchable": "manage_search",
  "read-pdf": "chrome_reader_mode",
  "merge-pdf": "library_add",
  "split-pdf": "call_split",
  "organize-pdf": "grid_view",
  "compress-pdf": "fit_page_width",
  "stamp-pdf": "approval",
  "encrypt-pdf": "lock",
  "decrypt-pdf": "lock",
};

export const GROUP_ICONS: Record<ToolDefinition["group"], IconName> = {
  convert: "note_add",
  export: "output",
  ocr: "document_scanner",
  pdf: "build",
};

export function ToolIcon({ tool, size = 18 }: { tool: Pick<ToolDefinition, "id">; size?: number }) {
  return <Icon name={TOOL_ICONS[tool.id] ?? "description"} size={size} />;
}
