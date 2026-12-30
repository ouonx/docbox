// 首页和分类页的文字。
import type { ToolId } from "../product";

type Group = "convert" | "export" | "ocr" | "pdf";

/** 图标下面的短名字：文件夹标签已经说明了方向，不再重复“转 PDF”。 */
export const SHORT_NAME: Record<ToolId, string> = {
  "mixed-pdf": "各种文件", "batch-pdf": "整个文件夹", "word-pdf": "Word", "ppt-pdf": "PowerPoint", "sheet-pdf": "Excel / CSV",
  "text-pdf": "文本 / MD", "html-pdf": "网页 HTML", "images-pdf": "图片合并", "scan-pdf": "扫描件风格",
  "pdf-word": "Word", "pdf-excel": "Excel", "pdf-ppt": "PPT", "pdf-text": "TXT", "pdf-markdown": "Markdown", "pdf-images": "图片",
  "ocr-text": "TXT", "ocr-markdown": "Markdown", "ocr-word": "Word", "ocr-searchable": "可搜索 PDF",
  "read-pdf": "阅读和打印", "merge-pdf": "合并", "split-pdf": "拆分", "organize-pdf": "整理页面", "compress-pdf": "压缩",
  "stamp-pdf": "水印与页码", "encrypt-pdf": "加密", "decrypt-pdf": "解密",
};

/** 分类页里每个工具的一句话说明。 */
export const SHORT_NOTE: Record<ToolId, string> = {
  "mixed-pdf": "Word、PPT、Excel、网页和图片都能放，合成一个 PDF",
  "batch-pdf": "一个文件转成一个 PDF，失败的会列出原因",
  "word-pdf": "DOC、DOCX",
  "ppt-pdf": "PPT、PPTX，需要 Office 或 WPS",
  "sheet-pdf": "XLS、XLSX、CSV",
  "text-pdf": "标题、列表、表格和代码块都会排好",
  "html-pdf": "保留网页的排版和图片",
  "images-pdf": "多张图片按顺序合成一个 PDF",
  "scan-pdf": "把照片处理成扫描件的样子",
  "pdf-word": "尽量保留原来的版式",
  "pdf-excel": "找出页面里的表格",
  "pdf-ppt": "每页变成一张幻灯片",
  "pdf-text": "只取文字",
  "pdf-markdown": "带标题和列表标记的文字",
  "pdf-images": "每页一张 PNG，打包成 ZIP",
  "ocr-text": "认出图片里的字，存成纯文本",
  "ocr-markdown": "认出文字，保留标题和列表",
  "ocr-word": "变成可以编辑的 Word",
  "ocr-searchable": "样子不变，里面的字能搜索和复制",
  "read-pdf": "看、找、批注、打印",
  "merge-pdf": "几个 PDF 按顺序合成一个",
  "split-pdf": "按页数拆开，打包成 ZIP",
  "organize-pdf": "拖动排序、旋转、删除、插入",
  "compress-pdf": "让文件变小，方便发送",
  "stamp-pdf": "文字、图片水印和连续页码",
  "encrypt-pdf": "打开时要输入密码",
  "decrypt-pdf": "知道密码时，去掉密码",
};

export const GROUP_NOTE: Record<Group, string> = {
  convert: "把文档、文本和图片转成标准 PDF",
  export: "导出 Word、Excel、PPT、图片和文本",
  ocr: "图片和扫描件，离线转成能编辑的文字",
  pdf: "合并、拆分、整理、压缩、水印和加密",
};

export const HOME_TEXT = {
  ask: "把文件拖到这里",
  askNote: "可以一次放好几个，放好再选要做什么",
  letGo: "松手就放进来",
  or: "或者选择",
  file: "文件",
  orWord: "或",
  folder: "文件夹",
  many: (first: string, count: number) => `${first} 等 ${count} 个文件`,
  choose: "要做什么？指到哪个工具，纸先演给你看",
  noTool: "这几种文件不能一起处理，分开放就行",
  unknown: "这种文件还不支持",
  misfit: (tool: string, accepts: string) => `“${tool}”用不了这个文件，它支持：${accepts}`,
  misfitMany: (tool: string, accepts: string) => `“${tool}”不能一起处理这几个文件，它支持：${accepts}`,
  putBack: "重新放",
  openPdf: "直接打开",
  mergePdf: "合并成一个 PDF",
  toPdf: "转成 PDF",
  toOnePdf: "合成一个 PDF",
  watermark: "内部资料",
  pptLocked: "需要 WPS 或 LibreOffice，点一下看怎么装",
  tools: "工具",
};

export const ENGINE_TEXT = {
  title: "转换引擎",
  checking: "正在检测",
  checkingNote: "Office 和 WPS",
  failed: "转换组件没能运行",
  failedNote: "可能被杀毒软件拦住了",
  missing: "没找到 Office 或 WPS",
  missingNote: "PPT 暂时不能转，Word、Excel 用简易版式",
  and: " 和 ",
  docs: "Word", sheets: "Excel", slides: "PPT", comma: "、",
  builtin: "内置 PDF", builtinNote: "图片、网页、文本",
  ocr: "OCR", ocrNote: "离线识别文字",
  redetect: "重新检测",
  settings: "引擎设置",
  install: "怎么装",
  fix: "怎么处理",
};
