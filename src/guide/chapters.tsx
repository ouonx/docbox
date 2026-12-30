// 使用教程章节内容。每章：一句话用途 → 三步左右的操作 → 示意图 → 去试试 → 限制/提示。
import type { ReactNode } from "react";
import type { ToolId } from "../product";
import { AnnotDiagram, ConvertDiagram, EditDiagram, ExportDiagram, PagesDiagram, ReadDiagram, StartDiagram, ToolsDiagram, ViewDiagram } from "./diagrams";

export type ChapterGo = { label: string; tool: ToolId };

export type Chapter = {
  id: string;
  title: string;
  /** 目录里的短标题 */
  short: string;
  icon: string;
  lead: string;
  steps?: ReactNode[];
  diagram?: ReactNode;
  go?: ChapterGo[];
  /** 限制 / 提示 */
  note?: string;
};

export const Key = ({ children }: { children: string }) => <kbd>{children}</kbd>;

export const CHAPTERS: Chapter[] = [
  {
    id: "start", title: "开始使用", short: "开始使用", icon: "home",
    lead: "把文件拖进首页的盒子，选要做什么，点“开始”。",
    steps: [
      <>把文件拖到首页，盒子下面能用的工具会亮起来，点一个就带着文件进去。也可以先点文件夹里的工具，再放文件。</>,
      <>在工具页可以继续拖文件或整个文件夹进来，右边改设置，下面选保存位置，然后点“开始”。</>,
      <>完成后点文件名可以预览，也可以直接打开。以前处理过的文件在“转换历史”里。想不起工具在哪，按 <Key>Ctrl</Key> <Key>K</Key> 输入名字。</>,
    ],
    diagram: <StartDiagram />,
    go: [{ label: "选个工具试试", tool: "mixed-pdf" }, { label: "打开一个 PDF", tool: "read-pdf" }],
    note: "打开 PDF 会进入文档界面，顶部有四个模式按钮：阅读、页面、编辑、转换，下面几章逐个介绍。",
  },
  {
    id: "read", title: "阅读与查找", short: "阅读与查找", icon: "chrome_reader_mode",
    lead: "像阅读器一样连续滚动浏览，带缩略图、书签目录和全文搜索。",
    steps: [
      <>点左边的“阅读和打印”，把 PDF 拖进去，或者从盒子里点一个最近看过的。有密码的 PDF 会先问密码。</>,
      <>左侧切换缩略图与书签目录，点一下即可跳页；按 <Key>Ctrl</Key> <Key>F</Key> 在右栏搜索全文，找到的地方会高亮。</>,
      <>需要时旋转查看、切换暗色页面，或按 <Key>Ctrl</Key> <Key>P</Key> 打印。</>,
    ],
    diagram: <ReadDiagram />,
    go: [{ label: "打开 PDF 阅读", tool: "read-pdf" }],
    note: "旋转和暗色页面只影响显示，不会改动文件。扫描件没有文字时搜索不到内容，可先用“生成可搜索 PDF”。",
  },
  {
    id: "view", title: "看页面：平移与缩放", short: "平移与缩放", icon: "zoom_in",
    lead: "所有显示 PDF 的地方，拖动和缩放的方式都一样。",
    steps: [
      <>平移：按 <Key>H</Key> 切换抓手工具后拖动；按住 <Key>空格</Key> 可临时拖动，松开恢复；也可以按住鼠标中键拖动。</>,
      <>缩放：按住 <Key>Ctrl</Key> 滚动滚轮，或在触控板上双指捏合，会以鼠标位置为中心缩放，范围 10%–800%。</>,
      <><Key>Ctrl</Key> <Key>0</Key> 适应宽度，<Key>Ctrl</Key> <Key>1</Key> 实际大小，<Key>Ctrl</Key> <Key>+</Key> / <Key>Ctrl</Key> <Key>-</Key> 放大缩小。</>,
    ],
    diagram: <ViewDiagram />,
    go: [{ label: "打开 PDF 试试", tool: "read-pdf" }],
    note: "阅读、页面、编辑等所有显示 PDF 的地方，平移和缩放的操作方式都一样。",
  },
  {
    id: "pages", title: "整理页面", short: "整理页面", icon: "grid_view",
    lead: "在缩略图网格里重新安排页面，也可以把多个 PDF 合并后一起重排。",
    steps: [
      <>打开 PDF 后进入“页面”模式，或在首页选择“整理 PDF 页面”（可一次加入多个 PDF）。</>,
      <>拖动缩略图调整顺序；选中页面后可旋转、删除、复制，或在它后面插入空白页、插入别的 PDF。</>,
      <>点“保存为新 PDF”，原文件不变。只要其中几页时，选中后点“导出选中页”。</>,
    ],
    diagram: <PagesDiagram />,
    go: [{ label: "整理 PDF 页面", tool: "organize-pdf" }],
    note: "拆分、合并、压缩等批量操作见“PDF 工具”一章。",
  },
  {
    id: "edit", title: "编辑 · 改内容", short: "编辑 · 改内容", icon: "edit",
    lead: "直接在页面上改文字、加文字、换图片、画形状，原文件始终不变，满意后“另存为…”。",
    steps: [
      <>进入“编辑”模式，顶栏左边是“改内容”。点页面上的文字行，直接在原位修改；拖动文字行可以移动位置。</>,
      <>选中文字后，用文字格式栏改字体（电脑里已安装的字体）、字号、颜色、粗体、斜体、下划线、删除线、对齐、行距、字距和透明度。</>,
      <>还能加文字（文本框可自动换行）、加图片并移动缩放替换删除、画矩形椭圆直线，或用白色遮盖盖住内容；元数据可以查看和清理。<Key>Ctrl</Key> <Key>Z</Key> / <Key>Ctrl</Key> <Key>Y</Key> 撤销重做，<Key>Ctrl</Key> <Key>S</Key> 另存为。</>,
    ],
    diagram: <EditDiagram />,
    go: [{ label: "打开 PDF 开始编辑", tool: "read-pdf" }],
    note: "适合小改动：按行修改，不做段落重排；竖排文字和特殊字体只能遮盖覆写。遮盖只是盖住，底下的文字仍可被复制和搜索。",
  },
  {
    id: "annot", title: "编辑 · 标注与签名", short: "标注与签名", icon: "ink_highlighter",
    lead: "在同一个“编辑”模式里切到“标注”，圈点批注、签名盖章，其他阅读器也能看到。",
    steps: [
      <>顶栏切到“标注”：高亮、下划线、删除线、文字框、便签、画笔、矩形、箭头、印章、签名都在这里。</>,
      <>选好工具后在页面上拖动或点击落笔；选中某个标注可以移动、调整，按 <Key>Delete</Key> 删除，<Key>Esc</Key> 取消当前操作。</>,
      <>签名：把常用签名存进签名库，下次直接选用。最后“另存为…”生成带标注的新 PDF。</>,
    ],
    diagram: <AnnotDiagram />,
    go: [{ label: "打开 PDF 开始标注", tool: "read-pdf" }],
    note: "标注写成标准 PDF 注释，常见阅读器都能显示；改内容和标注共用一套撤销与重做。",
  },
  {
    id: "topdf", title: "转成 PDF", short: "转成 PDF", icon: "note_add",
    lead: "把 Word、Excel、PPT、文本、网页和图片转成 PDF，Office 文件借用本机的 Office 或 WPS 排版。",
    steps: [
      <>“文件转 PDF”把不同类型的文件合成一个 PDF；“批量转 PDF”一个文件转一个；也可以用 Word、PowerPoint、Excel 等专用工具。</>,
      <>添加文件或整个文件夹，选择保存位置，点“开始”；每个文件都有单独的进度和结果。</>,
      <>图片合并 PDF 按列表顺序成页，可上移下移调整；扫描件风格 PDF 会做灰度和对比度增强。</>,
    ],
    diagram: <ConvertDiagram />,
    go: [{ label: "文件转 PDF", tool: "mixed-pdf" }, { label: "图片合并 PDF", tool: "images-pdf" }],
    note: "Word、Excel 没有 Office / WPS 时有内置简易版式，PowerPoint 则必须有 Office 或 WPS。文本、Markdown、HTML 和图片转换已内置。",
  },
  {
    id: "export", title: "从 PDF 导出与 OCR", short: "导出与 OCR", icon: "output",
    lead: "把 PDF 导出为 Word、Excel、PPT、图片、文本，扫描件用离线 OCR 识别成文字。",
    steps: [
      <>电子版 PDF：选“PDF 转 Word / Excel / PPT / 文本 / Markdown / 图片”，加文件、选位置、开始。Excel 导出会识别有框和无框表格。</>,
      <>扫描件或图片：选 OCR 转 TXT、Markdown 或 Word，在本机离线识别中文和英文，低置信度的内容会被标记。</>,
      <>想让扫描 PDF 能搜索和复制：用“生成可搜索 PDF”，保留原页面并加入隐藏文字层。</>,
    ],
    diagram: <ExportDiagram />,
    go: [{ label: "PDF 转 Word", tool: "pdf-word" }, { label: "生成可搜索 PDF", tool: "ocr-searchable" }],
    note: "复杂版式导出后可能需要微调；扫描质量越好，OCR 越准。",
  },
  {
    id: "tools", title: "PDF 工具", short: "PDF 工具", icon: "build",
    lead: "合并、拆分、压缩、水印页码和加解密，都是选工具、加文件、开始三步。",
    steps: [
      <>合并 PDF：按列表顺序合成一个文件；拆分 PDF：按单页或每 N 页拆开，结果自动打包 ZIP。</>,
      <>压缩 PDF 做无损结构优化；水印与页码可添加文字、图片或图案水印，也可加连续页码。</>,
      <>加密 PDF 使用 AES-256 密码；解密 PDF 输入原密码，导出不再加密的副本。</>,
    ],
    diagram: <ToolsDiagram />,
    go: [{ label: "合并 PDF", tool: "merge-pdf" }, { label: "拆分 PDF", tool: "split-pdf" }, { label: "水印与页码", tool: "stamp-pdf" }],
    note: "加密密码无法找回，请自行保管。压缩不会降低图片质量，已经很精简的文件体积变化很小。",
  },
];

export type ShortcutGroup = { title: string; rows: { keys: string[]; text: string }[] };

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: "看页面",
    rows: [
      { keys: ["H"], text: "切换抓手工具" },
      { keys: ["空格"], text: "按住临时拖动页面" },
      { keys: ["中键"], text: "按住鼠标中键拖动" },
      { keys: ["Ctrl", "滚轮"], text: "以鼠标位置为中心缩放（10%–800%）" },
      { keys: ["Ctrl", "0"], text: "适应宽度" },
      { keys: ["Ctrl", "1"], text: "实际大小" },
      { keys: ["Ctrl", "+"], text: "放大" },
      { keys: ["Ctrl", "-"], text: "缩小" },
    ],
  },
  {
    title: "文档",
    rows: [
      { keys: ["Ctrl", "K"], text: "查找工具" },
      { keys: ["Ctrl", "F"], text: "全文搜索" },
      { keys: ["Ctrl", "P"], text: "打印" },
      { keys: ["Ctrl", "S"], text: "另存为（编辑模式）" },
    ],
  },
  {
    title: "编辑",
    rows: [
      { keys: ["Ctrl", "Z"], text: "撤销" },
      { keys: ["Ctrl", "Y"], text: "重做" },
      { keys: ["Delete"], text: "删除选中的内容" },
      { keys: ["Esc"], text: "取消当前操作" },
    ],
  },
];

export const PRIVACY_POINTS: { title: string; text: string }[] = [
  { title: "文件不上传", text: "转换、整理、编辑、标注、OCR 全部在这台电脑上完成。" },
  { title: "OCR 离线识别", text: "中文和英文识别不需要联网。" },
  { title: "借用本机软件", text: "Office、Word、Excel、PPT 转 PDF 使用本机已安装的 Office 或 WPS，文件不会离开电脑。" },
  { title: "原文件不变", text: "编辑和标注只在“另存为…”时生成新文件，原文件保持原样。" },
  { title: "转换历史在本机", text: "可在“设置”里关闭记录，或随时清空。" },
];
