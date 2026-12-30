// 签名：手写 / 导入图片 / 输入文字生成。签名库存放在应用数据目录 signatures\（PNG + index.json），由 Rust 命令读写。
import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Layer } from "../../components/Layer";
import { Icon } from "../../icons/Icon";
export type SignatureEntry = { id: string; name: string; kind: string; created: number; path: string };

const TYPE_FONTS = [
  { label: "楷体", css: "KaiTi, STKaiti, serif" },
  { label: "行楷", css: "STXingkai, KaiTi, serif" },
  { label: "仿宋", css: "FangSong, serif" },
  { label: "手写英文", css: "\"Segoe Script\", \"Brush Script MT\", cursive" },
];
const INKS = ["#1f1f1f", "#1a3c9e", "#b3261e"];
const MAX_SIDE = 1200;

/** 裁掉透明边并限制最长边，返回 PNG。 */
async function finalize(canvas: HTMLCanvasElement): Promise<{ png: Uint8Array; ratio: number } | null> {
  const ctx = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  out.getContext("2d")!.drawImage(canvas, x0, y0, w, h, 0, 0, out.width, out.height);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return { png: new Uint8Array(await blob.arrayBuffer()), ratio: out.width / out.height };
}

export async function signatureDataUrl(entry: SignatureEntry): Promise<{ image: string; ratio: number }> {
  const blob = await (await fetch(`${convertFileSrc(entry.path)}?v=${entry.created}`)).blob();
  const image = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(blob); });
  const ratio = await new Promise<number>((resolve) => { const img = new Image(); img.onload = () => resolve(img.naturalWidth / Math.max(1, img.naturalHeight)); img.onerror = () => resolve(3); img.src = image; });
  return { image, ratio };
}

type Props = { onClose: () => void; onUse: (entry: SignatureEntry) => void };

export function SignatureDialog({ onClose, onUse }: Props) {
  const [entries, setEntries] = useState<SignatureEntry[]>([]);
  const [mode, setMode] = useState<"library" | "draw" | "image" | "type">("library");
  const [error, setError] = useState("");
  const [ink, setInk] = useState(INKS[0]);
  const [pen, setPen] = useState(4);
  const [typed, setTyped] = useState("");
  const [typeFont, setTypeFont] = useState(TYPE_FONTS[0].css);
  const [removeWhite, setRemoveWhite] = useState(true);
  const [imagePath, setImagePath] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<{ x: number; y: number } | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    invoke<SignatureEntry[]>("list_signatures").then((list) => { setEntries(list); if (!list.length) setMode("draw"); }).catch((reason) => setError(String(reason)));
  }, []);

  // 每次切换方式都清空画布
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
    setDirty(false);
    setImagePath("");
  }, [mode]);

  // 输入文字：实时渲染到画布
  useEffect(() => {
    if (mode !== "type") return;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!typed.trim()) { setDirty(false); return; }
    let size = 150;
    ctx.font = `${size}px ${typeFont}`;
    const width = ctx.measureText(typed).width;
    if (width > canvas.width - 40) { size = Math.floor(size * (canvas.width - 40) / width); ctx.font = `${size}px ${typeFont}`; }
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.fillText(typed, 20, canvas.height / 2);
    setDirty(true);
  }, [mode, typed, typeFont, ink]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * (event.currentTarget.width / rect.width), y: (event.clientY - rect.top) * (event.currentTarget.height / rect.height) };
  };
  function down(event: React.PointerEvent<HTMLCanvasElement>) {
    if (mode !== "draw") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = point(event);
  }
  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const ctx = event.currentTarget.getContext("2d")!;
    const next = point(event);
    ctx.strokeStyle = ink; ctx.lineWidth = pen * 2; ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.beginPath(); ctx.moveTo(drawing.current.x, drawing.current.y); ctx.lineTo(next.x, next.y); ctx.stroke();
    drawing.current = next;
    setDirty(true);
  }

  async function pickImage() {
    setError("");
    const selected = await open({ multiple: false, directory: false, filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }] });
    if (typeof selected !== "string") return;
    try {
      const bytes = await invoke<number[]>("read_image_file", { path: selected });
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      const img = await new Promise<HTMLImageElement>((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error("无法读取这张图片")); image.src = url; });
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight, 1);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      URL.revokeObjectURL(url);
      if (removeWhite) {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.data.length; i += 4) {
          const light = Math.min(data.data[i], data.data[i + 1], data.data[i + 2]);
          if (light > 235) data.data[i + 3] = 0; else if (light > 200) data.data[i + 3] = Math.round(data.data[i + 3] * (235 - light) / 35);
        }
        ctx.putImageData(data, 0, 0);
      }
      setImagePath(selected);
      setDirty(true);
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason));
    }
  }

  async function saveCurrent() {
    setError("");
    const result = await finalize(canvasRef.current!);
    if (!result) { setError("画布是空的"); return; }
    const name = mode === "type" ? typed.trim() : mode === "image" ? (imagePath.split(/[\\/]/).pop() || "图片签名") : `手写签名 ${new Date().toLocaleDateString()}`;
    try {
      const list = await invoke<SignatureEntry[]>("save_signature", { name, kind: mode, png: Array.from(result.png) });
      setEntries(list);
      if (list[0]) onUse(list[0]);
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function remove(id: string) {
    try { setEntries(await invoke<SignatureEntry[]>("delete_signature", { id })); } catch (reason) { setError(String(reason)); }
  }

  return (
    <Layer className="reader-modal-layer" onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") onClose(); }}>
      <div className="reader-modal dbx-sign-dialog" role="dialog" aria-label="签名">
        <div className="dbx-sign-head"><b>签名</b><button className="reader-tool" onClick={onClose} title="关闭" aria-label="关闭"><Icon name="close" size={16} /></button></div>
        <div className="reader-tabs" role="tablist">
          {(["library", "draw", "image", "type"] as const).map((key) => <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => setMode(key)}>{{ library: `我的签名（${entries.length}）`, draw: "手写", image: "导入图片", type: "输入文字" }[key]}</button>)}
        </div>
        {mode === "library" ? (
          <div className="dbx-sign-library">
            {entries.length ? entries.map((entry) => (
              <div key={entry.id} className="dbx-sign-item">
                <button onClick={() => onUse(entry)} title="点击后在页面上单击放置"><img src={`${convertFileSrc(entry.path)}?v=${entry.created}`} alt={entry.name} /></button>
                <small title={entry.name}>{entry.name}</small>
                <button className="dbx-sign-remove" onClick={() => void remove(entry.id)} title="删除这个签名">删除</button>
              </div>
            )) : <p className="dbx-sign-empty">还没有保存的签名。选择“手写”“导入图片”或“输入文字”新建一个。</p>}
          </div>
        ) : (
          <>
            <div className="dbx-sign-options">
              {mode !== "image" ? <span className="dbx-sign-inks">{INKS.map((value) => <button key={value} className={value === ink ? "active" : ""} style={{ background: value }} onClick={() => setInk(value)} aria-label={`颜色 ${value}`} />)}</span> : null}
              {mode === "draw" ? <label>笔宽 <input type="range" min="2" max="9" value={pen} onChange={(event) => setPen(Number(event.currentTarget.value))} /></label> : null}
              {mode === "type" ? <><input className="dbx-sign-text" value={typed} onChange={(event) => setTyped(event.currentTarget.value)} placeholder="输入姓名" autoFocus maxLength={24} />
                <select value={typeFont} onChange={(event) => setTypeFont(event.currentTarget.value)}>{TYPE_FONTS.map((font) => <option key={font.label} value={font.css}>{font.label}</option>)}</select></> : null}
              {mode === "image" ? <><button className="button ghost small" onClick={() => void pickImage()}>选择图片…</button><label><input type="checkbox" checked={removeWhite} onChange={(event) => setRemoveWhite(event.currentTarget.checked)} /> 去除白色背景</label></> : null}
            </div>
            <canvas ref={canvasRef} className={`dbx-sign-canvas${mode === "draw" ? " draw" : ""}`} width={900} height={300} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drawing.current = null; }} />
            <div className="dbx-sign-actions">
              {mode === "draw" ? <button className="button ghost small" onClick={() => { const c = canvasRef.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setDirty(false); }}>清除</button> : null}
              <span className="reader-grow" />
              <button className="button primary small" disabled={!dirty} onClick={() => void saveCurrent()}>保存并使用</button>
            </div>
          </>
        )}
        {error ? <p className="error-text">{error}</p> : null}
        <p className="dbx-sign-hint">签名只保存在本机（应用数据目录），可反复使用。放置后可拖动、拖右下角缩放。这是手写签名图片，不是数字证书签名。</p>
      </div>
    </Layer>
  );
}
