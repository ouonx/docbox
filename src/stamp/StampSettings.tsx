// 水印与页码：选项、实时预览（PDF.js 渲染真实页面 + 与转换器同一套公式的 SVG 叠加）、模板。
// 字段与 src-tauri/scripts/converter.py 的 stamp_pdf(options) 一一对应。
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openLocalPdf } from "../reader/pdfjs";
import { Icon } from "../icons/Icon";
import { Slider } from "../components/Slider";
import { fileName } from "../tools/formats";
import { STAMP_TEXT as T } from "../text/stamp";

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
  watermark: { text: "内部资料", image: "", position: "center", count: 12, size: 34, opacity: 0.18, imageOpacity: 0.16, angle: -35, font: "hei" },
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

type Look = Pick<StampOptions["watermark"], "count" | "size" | "opacity" | "angle">;
const PRESETS: (Look & { label: string })[] = [
  { label: T.presetOne, count: 1, size: 46, opacity: 0.16, angle: -25 },
  { label: T.presetFour, count: 4, size: 30, opacity: 0.18, angle: -30 },
  { label: T.presetAll, count: 12, size: 34, opacity: 0.18, angle: -35 },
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

export function StampSettings({ options, onChange, sourcePath, password, before, after }: { options: StampOptions; onChange: (next: StampOptions) => void; sourcePath: string | null; password: string; /** 工具页放在设置列开头的文件列表、结尾的同名文件设置 */ before?: ReactNode; after?: ReactNode }) {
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

  const isLook = (look: Look) => (Object.keys(look) as (keyof Look)[]).every((key) => wm[key] === look[key]);

  return (
    <div className="stamp-settings">
      <div className="stamp-fields">
      {before}
      <section className="stamp-block">
        <h4>{T.mark}</h4>
        <label className="field"><span>{T.text}</span><input value={wm.text} onChange={(event) => mark({ text: event.currentTarget.value })} placeholder={T.none} /></label>
        <div className="stamp-presets">{PRESETS.map(({ label, ...look }) => <button key={label} aria-pressed={isLook(look)} className={isLook(look) ? "active" : ""} onClick={() => mark({ ...look, position: "center" })}>{label}</button>)}</div>
        <div className="stamp-grid">
          <Slider label={T.count} unit={T.countUnit} min={1} max={36} value={wm.count} onChange={(count) => mark({ count })} />
          <Slider label={T.size} unit=" pt" min={10} max={120} value={wm.size} onChange={(size) => mark({ size })} />
          <Slider label={T.opacity} unit="%" min={5} max={70} value={Math.round(wm.opacity * 100)} onChange={(value) => mark({ opacity: value / 100 })} />
          <Slider label={T.angle} unit="°" min={-90} max={90} step={5} value={wm.angle} onChange={(angle) => mark({ angle })} />
          <label className="field"><span>{T.font}</span><select value={wm.font} onChange={(event) => mark({ font: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
          {wm.count === 1 ? <label className="field"><span>{T.position}</span><select value={wm.position} onChange={(event) => mark({ position: event.currentTarget.value as Position9 })}>{POSITIONS9.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label> : null}
        </div>
        <div className="field"><span>{T.image}{wm.image ? <button className="text-link" onClick={() => mark({ image: "" })}>{T.imageClear}</button> : null}</span><button className="picker" title={wm.image} onClick={() => void pickImage()}><span>{wm.image ? fileName(wm.image) : T.imagePick}</span><Icon name="image" size={16} /></button></div>
        {wm.image ? <Slider label={T.imageOpacity} unit="%" min={5} max={70} value={Math.round(wm.imageOpacity * 100)} onChange={(value) => mark({ imageOpacity: value / 100 })} /> : null}
      </section>

      <section className="stamp-block">
        <label className="stamp-switch"><input type="checkbox" checked={options.pageNumber.enabled} onChange={(event) => numbering({ enabled: event.currentTarget.checked })} />{T.number}</label>
        {options.pageNumber.enabled ? <div className="stamp-grid">
          <label className="field"><span>{T.format}</span><select value={options.pageNumber.format} onChange={(event) => numbering({ format: event.currentTarget.value as StampOptions["pageNumber"]["format"] })}>{FORMATS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
          <label className="field"><span>{T.position}</span><select value={options.pageNumber.position} onChange={(event) => numbering({ position: event.currentTarget.value as EdgePosition })}>{EDGE_POSITIONS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
          <label className="field"><span>{T.from}</span><input type="number" min="0" max="99999" value={options.pageNumber.start} onChange={(event) => numbering({ start: Math.max(0, Math.min(99999, Number(event.currentTarget.value) || 0)) })} /></label>
          <label className="field"><span>{T.fontSize}</span><input type="number" min="6" max="48" value={options.pageNumber.size} onChange={(event) => numbering({ size: Math.max(6, Math.min(48, Number(event.currentTarget.value) || 11)) })} /></label>
          <label className="field"><span>{T.font}</span><select value={options.pageNumber.font} onChange={(event) => numbering({ font: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
          {options.pageNumber.format === "of-total" ? <label className="field"><span>{T.total}</span><select value={options.pageNumber.totalMode} onChange={(event) => numbering({ totalMode: event.currentTarget.value as "numbered" | "all" })}><option value="numbered">{T.totalNumbered}</option><option value="all">{T.totalAll}</option></select></label> : null}
        </div> : null}
      </section>

      <section className="stamp-block">
        <h4>{T.edges}</h4>
        <div className="stamp-grid">
          {(["header", "footer"] as const).map((edge) => <div className="field" key={edge}><span>{T[edge]}</span><div className="edge-row"><input value={options[edge].text} onChange={(event) => set({ [edge]: { ...options[edge], text: event.currentTarget.value } })} placeholder={T.none} aria-label={T[edge]} /><select value={options[edge].align} aria-label={T.align(T[edge])} onChange={(event) => set({ [edge]: { ...options[edge], align: event.currentTarget.value as "left" } })}><option value="left">{T.left}</option><option value="center">{T.center}</option><option value="right">{T.right}</option></select></div></div>)}
          {options.header.text || options.footer.text ? <>
            <label className="field"><span>{T.font}</span><select value={options.edgeFont} onChange={(event) => set({ edgeFont: event.currentTarget.value as FontKey })}>{FONTS.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}</select></label>
            <label className="field"><span>{T.fontSize}</span><input type="number" min="6" max="36" value={options.edgeSize} onChange={(event) => set({ edgeSize: Math.max(6, Math.min(36, Number(event.currentTarget.value) || 10)) })} /></label>
          </> : null}
        </div>
        <small className="stamp-note">{T.edgeNote}</small>
      </section>

      <section className="stamp-block">
        <h4>{T.range}</h4>
        <div className="stamp-grid">
          <label className="field"><span>{T.pages}</span><select value={options.range} onChange={(event) => set({ range: event.currentTarget.value as StampOptions["range"] })}><option value="all">{T.rangeAll}</option><option value="odd">{T.rangeOdd}</option><option value="even">{T.rangeEven}</option><option value="custom">{T.rangeCustom}</option></select></label>
          <label className="field"><span>{T.skip}</span><input type="number" min="0" max="99" value={options.skipFirst} onChange={(event) => set({ skipFirst: Math.max(0, Math.min(99, Number(event.currentTarget.value) || 0)) })} /></label>
        </div>
        {options.range === "custom" ? <label className="field"><span>{T.customPages}</span><input value={options.custom} onChange={(event) => set({ custom: event.currentTarget.value })} placeholder={T.customHint} /><small>{T.customNote}</small></label> : null}
        {targetError ? <p className="error-text">{targetError}</p> : pages && targetList.length < pages ? <small className="stamp-note">{T.targets(pages, targetList.length)}</small> : null}
      </section>

      <section className="stamp-block stamp-templates">
        <h4>{T.templates}</h4>
        <div className="field-with-button"><input value={templateName} onChange={(event) => setTemplateName(event.currentTarget.value)} placeholder={T.templateName} aria-label={T.templateName} maxLength={30} /><button onClick={saveTemplate}>{T.templateSave}</button></div>
        {templates.length ? <ul>{templates.map((item) => <li key={item.name}><button onClick={() => onChange(mergeOptions(item.options))} title={T.templateUse}>{item.name}</button><button className="text-link muted" onClick={() => removeTemplate(item.name)}>{T.templateRemove}</button></li>)}</ul> : <small className="stamp-note">{T.templateNote}</small>}
      </section>
      {after}
      </div>

      <section className="watermark-preview-card" onKeyDown={(event) => {
        // ← → 翻页（滑动条与输入框自己处理方向键）
        const target = event.target as HTMLElement;
        if (!pages || target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA") return;
        if (event.key === "ArrowLeft") { event.preventDefault(); goPage(previewPage - 1); }
        if (event.key === "ArrowRight") { event.preventDefault(); goPage(previewPage + 1); }
      }}>
        <header><b>{T.preview}</b><span>{rendered ? <>第 <input className="stamp-preview-page" type="number" min="1" max={pages} value={previewPage} onChange={(event) => goPage(Number(event.currentTarget.value) || 1)} aria-label="预览页码" /> / {pages} 页</> : T.previewEmpty}</span></header>
        <div className="stamp-stage"><div className="stamp-preview" style={{ aspectRatio: `${W} / ${H}`, "--ratio": W / H } as CSSProperties}>
          {rendered ? <img src={rendered.url} alt="" /> : <div className="mock-document-lines">{Array.from({ length: 22 }, (_, index) => <i key={index} />)}</div>}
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
        </div></div>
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
    </div>
  );
}
