// v0.7 P2 水印与页码精进：选项、实时预览（PDF.js 渲染真实页面 + 与转换器同一套公式的 SVG 叠加）、模板。
// 字段与 src-tauri/scripts/converter.py 的 stamp_pdf(options) 一一对应。
import { useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openLocalPdf } from "../reader/pdfjs";
import { Icon } from "../icons/Icon";

export type Position9 = "top-left" | "top-center" | "top-right" | "center-left" | "center" | "center-right" | "bottom-left" | "bottom-center" | "bottom-right";
export type EdgePosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";
export type FontKey = "hei" | "song" | "kai" | "yahei" | "fang" | "helvetica";
export type StampOptions = {
  range: "all" | "odd" | "even" | "custom";
  custom: string;
  skipFirst: number;
  watermark: { text: string; image: string; position: Position9; count: number; size: number; opacity: number; imageOpacity: number; angle: number; font: FontKey };
  pageNumber: { enabled: boolean; format: "plain" | "cn" | "of-total" | "dash"; start: number; position: EdgePosition; font: FontKey; size: number; totalMode: "numbered" | "all" };
  header: { text: string; align: "left" | "center" | "right" };
  footer: { text: string; align: "left" | "center" | "right" };
  edgeFont: FontKey;
  edgeSize: number;
};

export const DEFAULT_STAMP: StampOptions = {
  range: "all", custom: "", skipFirst: 0,
  watermark: { text: "", image: "", position: "center", count: 12, size: 34, opacity: 0.18, imageOpacity: 0.16, angle: -35, font: "hei" },
  pageNumber: { enabled: false, format: "cn", start: 1, position: "bottom-center", font: "hei", size: 11, totalMode: "numbered" },
  header: { text: "", align: "center" }, footer: { text: "", align: "center" }, edgeFont: "hei", edgeSize: 10,
};

export function stampIsEmpty(options: StampOptions) {
  return !options.watermark.text.trim() && !options.watermark.image && !options.pageNumber.enabled && !options.header.text.trim() && !options.footer.text.trim();
}

const FONTS: { key: FontKey; label: string; css: string }[] = [
  { key: "hei", label: "黑体", css: "SimHei, 'Microsoft YaHei', sans-serif" },
  { key: "song", label: "宋体", css: "SimSun, serif" },
  { key: "kai", label: "楷体", css: "KaiTi, STKaiti, serif" },
  { key: "yahei", label: "微软雅黑", css: "'Microsoft YaHei', sans-serif" },
  { key: "fang", label: "仿宋", css: "FangSong, serif" },
  { key: "helvetica", label: "Helvetica（仅西文数字）", css: "Helvetica, Arial, sans-serif" },
];
const fontCss = (key: FontKey) => FONTS.find((font) => font.key === key)?.css ?? "sans-serif";
const FORMATS: { key: StampOptions["pageNumber"]["format"]; label: string }[] = [
  { key: "plain", label: "1" }, { key: "cn", label: "第 1 页" }, { key: "of-total", label: "1 / 共 N 页" }, { key: "dash", label: "- 1 -" },
];
const EDGE_POSITIONS: { key: EdgePosition; label: string }[] = [
  { key: "top-left", label: "左上" }, { key: "top-center", label: "上中" }, { key: "top-right", label: "右上" },
  { key: "bottom-left", label: "左下" }, { key: "bottom-center", label: "下中" }, { key: "bottom-right", label: "右下" },
];
const POSITIONS9: { key: Position9; label: string }[] = [
  { key: "top-left", label: "左上" }, { key: "top-center", label: "顶部居中" }, { key: "top-right", label: "右上" },
  { key: "center-left", label: "左侧居中" }, { key: "center", label: "页面中央" }, { key: "center-right", label: "右侧居中" },
  { key: "bottom-left", label: "左下" }, { key: "bottom-center", label: "底部居中" }, { key: "bottom-right", label: "右下" },
];

// —— 与转换器一致的几何计算（PDF 坐标，y 向上） ——
export function watermarkPoints(width: number, height: number, position: string, count: number): [number, number][] {
  count = Math.max(1, Math.min(36, count));
  if (count > 1) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(count * width / Math.max(height, 1))));
    const rows = Math.ceil(count / columns);
    const points: [number, number][] = [];
    for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) points.push([width * (column + 0.5) / columns, height * (row + 0.5) / rows]);
    return points.slice(0, count);
  }
  const anchors: Record<string, [number, number]> = {
    "top-left": [0.18, 0.84], "top-center": [0.5, 0.84], "top-right": [0.82, 0.84], "center-left": [0.18, 0.5], center: [0.5, 0.5],
    "center-right": [0.82, 0.5], "bottom-left": [0.18, 0.16], "bottom-center": [0.5, 0.16], "bottom-right": [0.82, 0.16],
  };
  const [x, y] = anchors[position] ?? anchors.center;
  return [[width * x, height * y]];
}
const MARGIN = 28;
function edgeAnchor(position: string, width: number, height: number, size: number): [number, number, "start" | "middle" | "end"] {
  const [vertical, horizontal] = position.split("-");
  const y = vertical === "top" ? height - MARGIN * 0.8 - size * 0.8 : MARGIN * 0.8;
  if (horizontal === "left") return [MARGIN, y, "start"];
  if (horizontal === "right") return [width - MARGIN, y, "end"];
  return [width / 2, y, "middle"];
}
export function parsePageSet(spec: string, count: number): Set<number> | string {
  const pages = new Set<number>();
  for (const part of spec.split(/[,，、\s]+/).filter(Boolean)) {
    const match = part.match(/^(\d*)\s*[-~～—]\s*(\d*)$|^(\d+)$/);
    if (!match) return `页码范围格式不正确：${part}`;
    const first = match[3] ? Number(match[3]) : Number(match[1] || 1);
    const last = match[3] ? Number(match[3]) : Number(match[2] || count);
    if (first < 1 || last < first) return `页码范围格式不正确：${part}`;
    for (let n = first; n <= Math.min(last, count); n += 1) pages.add(n);
  }
  return pages.size ? pages : "自定义范围里没有有效页码";
}
export function stampTargets(options: StampOptions, count: number): number[] | string {
  let chosen: Set<number>;
  if (options.range === "odd") chosen = new Set(Array.from({ length: count }, (_, i) => i + 1).filter((n) => n % 2));
  else if (options.range === "even") chosen = new Set(Array.from({ length: count }, (_, i) => i + 1).filter((n) => n % 2 === 0));
  else if (options.range === "custom") { const parsed = parsePageSet(options.custom, count); if (typeof parsed === "string") return parsed; chosen = parsed; }
  else chosen = new Set(Array.from({ length: count }, (_, i) => i + 1));
  return [...chosen].filter((n) => n > Math.max(0, options.skipFirst)).sort((a, b) => a - b);
}
export function pageLabel(format: StampOptions["pageNumber"]["format"], n: number, total: number) {
  return format === "cn" ? `第 ${n} 页` : format === "of-total" ? `${n} / 共 ${total} 页` : format === "dash" ? `- ${n} -` : String(n);
}

// —— 模板（localStorage，失败时只是不保存） ——
const TEMPLATE_KEY = "docbox.stamp.templates.v1";
type Template = { name: string; options: StampOptions };
function readTemplates(): Template[] { try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || "[]") as Template[]; } catch { return []; } }
function writeTemplates(list: Template[]) { try { localStorage.setItem(TEMPLATE_KEY, JSON.stringify(list)); return true; } catch { return false; } }
const mergeOptions = (value: Partial<StampOptions>): StampOptions => ({
  ...DEFAULT_STAMP, ...value,
  watermark: { ...DEFAULT_STAMP.watermark, ...value.watermark }, pageNumber: { ...DEFAULT_STAMP.pageNumber, ...value.pageNumber },
  header: { ...DEFAULT_STAMP.header, ...value.header }, footer: { ...DEFAULT_STAMP.footer, ...value.footer },
});

type Rendered = { url: string; width: number; height: number; pages: number };

export function StampSettings({ options, onChange, sourcePath, password }: { options: StampOptions; onChange: (next: StampOptions) => void; sourcePath: string | null; password: string }) {
  const [templates, setTemplates] = useState<Template[]>(readTemplates);
  const [templateName, setTemplateName] = useState("");
  const [previewPage, setPreviewPage] = useState(1);
  // 拖动滑动条时不必每一格都重新渲染：停顿 120ms 后再渲染该页
  const [renderPage, setRenderPage] = useState(1);
  useEffect(() => { const timer = window.setTimeout(() => setRenderPage(previewPage), 120); return () => window.clearTimeout(timer); }, [previewPage]);
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [imageRatio, setImageRatio] = useState(1);
  const set = (patch: Partial<StampOptions>) => onChange({ ...options, ...patch });
  const mark = (patch: Partial<StampOptions["watermark"]>) => onChange({ ...options, watermark: { ...options.watermark, ...patch } });
  const numbering = (patch: Partial<StampOptions["pageNumber"]>) => onChange({ ...options, pageNumber: { ...options.pageNumber, ...patch } });

  // 预览：用 PDF.js 渲染当前文件的指定页
  useEffect(() => {
    setPreviewError("");
    if (!sourcePath || !/\.pdf$/i.test(sourcePath)) { setRendered(null); return; }
    let cancelled = false;
    let url = "";
    (async () => {
      const { doc, task } = await openLocalPdf(sourcePath, async () => password || null, password || null);
      try {
        const pageNumber = Math.min(Math.max(1, renderPage), doc.numPages);
        const page = await doc.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 560 / Math.max(base.width, base.height) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport, background: "#ffffff" }).promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
        if (!blob || cancelled) return;
        url = URL.createObjectURL(blob);
        setRendered({ url, width: base.width, height: base.height, pages: doc.numPages });
      } finally {
        void task.destroy();
      }
    })().catch((reason) => { if (!cancelled) { setRendered(null); setPreviewError(`无法预览：${reason?.message ?? String(reason)}`); } });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [sourcePath, password, renderPage]);

  useEffect(() => {
    if (!options.watermark.image) return;
    const img = new Image();
    img.onload = () => setImageRatio(img.naturalHeight / Math.max(1, img.naturalWidth));
    img.src = convertFileSrc(options.watermark.image);
  }, [options.watermark.image]);

  const pages = rendered?.pages ?? 0;
  const targets = useMemo(() => (pages ? stampTargets(options, pages) : []), [options, pages]);
  const targetError = typeof targets === "string" ? targets : "";
  const targetList = typeof targets === "string" ? [] : targets;
  const included = targetList.includes(previewPage);
  const ordinal = targetList.indexOf(previewPage) + options.pageNumber.start;
  const total = options.pageNumber.totalMode === "numbered" ? targetList.length + options.pageNumber.start - 1 : pages;
  useEffect(() => { if (pages && previewPage > pages) setPreviewPage(pages); }, [pages, previewPage]);
  const goPage = (n: number) => setPreviewPage(Math.max(1, Math.min(pages || 1, n)));
  // 滑动条轨道：应用的页用强调色，跳过的页用暗色（连续的页合并成一段）
  const rangeTrack = useMemo(() => {
    if (!pages) return undefined;
    const chosen = new Set(targetList);
    const stops: string[] = [];
    let start = 1;
    for (let n = 2; n <= pages + 1; n += 1) {
      if (n <= pages && chosen.has(n) === chosen.has(start)) continue;
      const color = chosen.has(start) ? "var(--db-acc)" : "var(--db-line)";
      stops.push(`${color} ${((start - 1) / pages) * 100}% ${((n - 1) / pages) * 100}%`);
      start = n;
    }
    return `linear-gradient(to right, ${stops.join(", ")})`;
  }, [pages, targetList]);

  async function pickImage() {
    const selected = await open({ multiple: false, directory: false, filters: [{ name: "水印图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"] }] });
    if (typeof selected === "string") mark({ image: selected });
  }
  function saveTemplate() {
    const name = templateName.trim() || `模板 ${templates.length + 1}`;
    const next = [{ name, options }, ...templates.filter((item) => item.name !== name)].slice(0, 20);
    if (writeTemplates(next)) { setTemplates(next); setTemplateName(""); }
  }
  function removeTemplate(name: string) { const next = templates.filter((item) => item.name !== name); writeTemplates(next); setTemplates(next); }

  const W = rendered?.width ?? 595;
  const H = rendered?.height ?? 842;
  const y = (value: number) => H - value;
  const wm = options.watermark;

  return (
    <div className="stamp-settings">
      <section className="stamp-block">
        <h4>水印</h4>
        <label className="field"><span>水印文字</span><input value={wm.text} onChange={(event) => mark({ text: event.currentTarget.value })} placeholder="例如：内部资料 / FNT" /></label>
        <div className="watermark-presets"><span>快速样式</span><div>
          <button onClick={() => mark({ count: 1, position: "center", size: 46, opacity: 0.16, angle: -25 })}>居中淡印</button>
          <button onClick={() => mark({ count: 4, size: 30, opacity: 0.18, angle: -30 })}>四处标记</button>
          <button className="recommended" onClick={() => mark({ count: 12, size: 34, opacity: 0.18, angle: -35 })}>斜向铺满页面</button>
        </div></div>
        <div className="stamp-grid">
          <label className="field compact-range"><span>平铺密度 <b>{wm.count === 1 ? "单个" : `${wm.count} 个`}</b></span><input type="range" min="1" max="36" value={wm.count} onChange={(event) => mark({ count: Number(event.currentTarget.value) })} /></label>
          {wm.count === 1 ? <label className="field"><span>位置</span><select value={wm.position} onChange={(event) => mark({ position: event.currentTarget.value as Position9 })}>{POSITIONS9.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label> : null}
          <label className="field compact-range"><span>文字大小 <b>{wm.size} pt</b></span><input type="range" min="10" max="120" value={wm.size} onChange={(event) => mark({ size: Number(event.currentTarget.value) })} /></label>
          <label className="field compact-range"><span>透明度 <b>{Math.round(wm.opacity * 100)}%</b></span><input type="range" min="5" max="70" value={Math.round(wm.opacity * 100)} onChange={(event) => mark({ opacity: Number(event.currentTarget.value) / 100 })} /></label>
          <label className="field compact-range"><span>旋转角度 <b>{wm.angle}°</b></span><input type="range" min="-90" max="90" step="5" value={wm.angle} onChange={(event) => mark({ angle: Number(event.currentTarget.value) })} /></label>
          <label className="field"><span>字体</span><select value={wm.font} onChange={(event) => mark({ font: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
        </div>
        <label className="field watermark-image-field"><span>图片 / 图案水印</span><div className="field-with-button"><input value={wm.image} readOnly placeholder="可选择 Logo、印章或自定义图案" /><button onClick={() => void pickImage()}>选择图片</button></div><small>按上面的密度、角度排列，透明度 {Math.round(wm.imageOpacity * 100)}%。</small>{wm.image ? <button className="inline-clear" onClick={() => mark({ image: "" })}>清除图片水印</button> : null}</label>
      </section>

      <section className="stamp-block">
        <h4>页码</h4>
        <label className="check-field"><input type="checkbox" checked={options.pageNumber.enabled} onChange={(event) => numbering({ enabled: event.currentTarget.checked })} /><span><b>添加页码</b><small>按下方范围连续编号</small></span></label>
        {options.pageNumber.enabled ? <div className="stamp-grid">
          <label className="field"><span>格式</span><select value={options.pageNumber.format} onChange={(event) => numbering({ format: event.currentTarget.value as StampOptions["pageNumber"]["format"] })}>{FORMATS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
          <label className="field"><span>起始数字</span><input type="number" min="0" max="99999" value={options.pageNumber.start} onChange={(event) => numbering({ start: Math.max(0, Math.min(99999, Number(event.currentTarget.value) || 0)) })} /></label>
          <label className="field"><span>位置</span><select value={options.pageNumber.position} onChange={(event) => numbering({ position: event.currentTarget.value as EdgePosition })}>{EDGE_POSITIONS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
          <label className="field"><span>字体</span><select value={options.pageNumber.font} onChange={(event) => numbering({ font: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
          <label className="field"><span>字号</span><input type="number" min="6" max="48" value={options.pageNumber.size} onChange={(event) => numbering({ size: Math.max(6, Math.min(48, Number(event.currentTarget.value) || 11)) })} /></label>
          {options.pageNumber.format === "of-total" ? <label className="field"><span>“共 N 页”的 N</span><select value={options.pageNumber.totalMode} onChange={(event) => numbering({ totalMode: event.currentTarget.value as "numbered" | "all" })}><option value="numbered">参与编号的页数</option><option value="all">文件总页数</option></select></label> : null}
        </div> : null}
      </section>

      <section className="stamp-block">
        <h4>页眉页脚</h4>
        <div className="stamp-grid">
          <label className="field"><span>页眉</span><input value={options.header.text} onChange={(event) => set({ header: { ...options.header, text: event.currentTarget.value } })} placeholder="可用 {page} {total}" /></label>
          <label className="field"><span>页眉对齐</span><select value={options.header.align} onChange={(event) => set({ header: { ...options.header, align: event.currentTarget.value as "left" } })}><option value="left">左</option><option value="center">中</option><option value="right">右</option></select></label>
          <label className="field"><span>页脚</span><input value={options.footer.text} onChange={(event) => set({ footer: { ...options.footer, text: event.currentTarget.value } })} placeholder="例如：内部资料 请勿外传" /></label>
          <label className="field"><span>页脚对齐</span><select value={options.footer.align} onChange={(event) => set({ footer: { ...options.footer, align: event.currentTarget.value as "left" } })}><option value="left">左</option><option value="center">中</option><option value="right">右</option></select></label>
          <label className="field"><span>页眉页脚字体</span><select value={options.edgeFont} onChange={(event) => set({ edgeFont: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
          <label className="field"><span>字号</span><input type="number" min="6" max="36" value={options.edgeSize} onChange={(event) => set({ edgeSize: Math.max(6, Math.min(36, Number(event.currentTarget.value) || 10)) })} /></label>
        </div>
      </section>

      <section className="stamp-block">
        <h4>应用范围</h4>
        <div className="stamp-grid">
          <label className="field"><span>页面</span><select value={options.range} onChange={(event) => set({ range: event.currentTarget.value as StampOptions["range"] })}><option value="all">全部页面</option><option value="odd">奇数页</option><option value="even">偶数页</option><option value="custom">自定义</option></select></label>
          <label className="field"><span>跳过封面（前几页）</span><input type="number" min="0" max="99" value={options.skipFirst} onChange={(event) => set({ skipFirst: Math.max(0, Math.min(99, Number(event.currentTarget.value) || 0)) })} /></label>
        </div>
        {options.range === "custom" ? <label className="field"><span>自定义页码</span><input value={options.custom} onChange={(event) => set({ custom: event.currentTarget.value })} placeholder="例如 1-3,5,8-" /><small>按文件中的实际页序（第 1 张起）。</small></label> : null}
        {targetError ? <p className="error-text">{targetError}</p> : pages ? <small className="stamp-range-hint">共 {pages} 页，将处理 {targetList.length} 页{targetList.length ? `（第 ${targetList.slice(0, 6).join("、")}${targetList.length > 6 ? "…" : ""} 张）` : ""}</small> : null}
      </section>

      <section className="watermark-preview-card" onKeyDown={(event) => {
        // ← → 翻页（滑动条与输入框自己处理方向键）
        const target = event.target as HTMLElement;
        if (!pages || target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA") return;
        if (event.key === "ArrowLeft") { event.preventDefault(); goPage(previewPage - 1); }
        if (event.key === "ArrowRight") { event.preventDefault(); goPage(previewPage + 1); }
      }}>
        <header><b>实时预览</b><span>{rendered ? <>第 <input className="stamp-preview-page" type="number" min="1" max={pages} value={previewPage} onChange={(event) => goPage(Number(event.currentTarget.value) || 1)} aria-label="预览页码" /> / {pages} 页</> : "选择 PDF 后显示真实页面"}</span></header>
        <div className="stamp-preview" style={{ aspectRatio: `${W} / ${H}` }}>
          {rendered ? <img src={rendered.url} alt="" /> : <div className="mock-document-lines"><i /><i /><i /><i /><i /></div>}
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {(!rendered || included) && wm.text ? watermarkPoints(W, H, wm.position, wm.count).map(([x, py], index) => (
              <text key={index} transform={`translate(${x} ${y(py)}) rotate(${wm.angle})`} y={wm.size * 0.32} textAnchor="middle" fontSize={wm.size} fontFamily={fontCss(wm.font)} fill="#40474d" fillOpacity={wm.opacity}>{wm.text}</text>
            )) : null}
            {(!rendered || included) && wm.image ? watermarkPoints(W, H, wm.position, wm.count).map(([x, py], index) => {
              const w = Math.min(W * 0.2, 130) * (wm.count === 1 ? 1.6 : 1);
              const h = w * imageRatio;
              return <image key={`i${index}`} href={convertFileSrc(wm.image)} transform={`translate(${x} ${y(py)}) rotate(${wm.angle})`} x={-w / 2} y={-h / 2} width={w} height={h} opacity={wm.imageOpacity} preserveAspectRatio="xMidYMid meet" />;
            }) : null}
            {(!rendered || included) && options.pageNumber.enabled ? (() => {
              const [x, py, anchor] = edgeAnchor(options.pageNumber.position, W, H, options.pageNumber.size);
              return <text x={x} y={y(py)} textAnchor={anchor} fontSize={options.pageNumber.size} fontFamily={fontCss(options.pageNumber.font)} fill="#333">{pageLabel(options.pageNumber.format, rendered ? ordinal : options.pageNumber.start, rendered ? total : 8)}</text>;
            })() : null}
            {(!rendered || included) ? ([[options.header, "top"], [options.footer, "bottom"]] as const).map(([edge, vertical]) => {
              if (!edge.text.trim()) return null;
              const [x, edgeY, anchor] = edgeAnchor(`${vertical}-${edge.align}`, W, H, options.edgeSize);
              const shared = options.pageNumber.enabled && options.pageNumber.position === `${vertical}-${edge.align}`;
              const shift = shared ? Math.max(6, Math.min(48, options.pageNumber.size)) * 1.4 : 0;
              const py = vertical === "top" ? edgeY - shift : edgeY + shift;
              const n = rendered ? ordinal : options.pageNumber.start;
              return <text key={vertical} x={x} y={y(py)} textAnchor={anchor} fontSize={options.edgeSize} fontFamily={fontCss(options.edgeFont)} fill="#4d4d4d">{edge.text.trim().replace(/\{page\}/g, String(n)).replace(/\{total\}/g, String(rendered ? total : 8))}</text>;
            }) : null}
          </svg>
        </div>
        {rendered && pages > 0 ? <>
          {!included ? <p className="stamp-skip-note" role="status">第 {previewPage} 页不在所选范围内，这一页不会添加。</p> : null}
          <div className="stamp-pager">
            <button className="stamp-pager-step prev" onClick={() => goPage(previewPage - 1)} disabled={previewPage <= 1} title="上一页（←）" aria-label="上一页"><Icon name="keyboard_arrow_down" size={18} /></button>
            <input className="stamp-pager-range" type="range" min={1} max={pages} step={1} value={previewPage} onChange={(event) => goPage(Number(event.currentTarget.value))} disabled={pages <= 1}
              style={{ background: rangeTrack }} aria-label="预览页" aria-valuetext={`第 ${previewPage} 页，${included ? "会添加" : "不会添加"}`} />
            <button className="stamp-pager-step next" onClick={() => goPage(previewPage + 1)} disabled={previewPage >= pages} title="下一页（→）" aria-label="下一页"><Icon name="keyboard_arrow_down" size={18} /></button>
          </div>
          <div className="stamp-pager-legend"><span><i className="on" />添加（{targetList.length} 页）</span><span><i />跳过（{pages - targetList.length} 页）</span><span className="grow" /><small>← → 翻页</small></div>
        </> : null}
        {previewError ? <small className="error-text">{previewError}</small> : null}
      </section>

      <section className="stamp-block stamp-templates">
        <h4>模板</h4>
        <div className="field-with-button"><input value={templateName} onChange={(event) => setTemplateName(event.currentTarget.value)} placeholder="模板名称" maxLength={30} /><button onClick={saveTemplate}>保存当前设置</button></div>
        {templates.length ? <ul>{templates.map((item) => <li key={item.name}><button onClick={() => onChange(mergeOptions(item.options))} title="套用此模板">{item.name}</button><button className="inline-clear" onClick={() => removeTemplate(item.name)}>删除</button></li>)}</ul> : <small>保存后可一键套用（只保存在本机）。</small>}
      </section>
    </div>
  );
}
