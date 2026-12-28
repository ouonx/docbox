// v0.7 P2 标注：单页叠加层。用 React portal 挂到 PDF.js 的页面 div 里，按当前视口（缩放、旋转）把 PDF 坐标画成 SVG/HTML。
import { useRef, useState } from "react";
import type { Annot, SignatureAnnot, Tool, Viewport } from "./model";
import { annotViewBox, moveAnnot, newId, normRect, rectToView, viewToRect } from "./model";

export type Placement = { image: string; ratio: number } | null;

type Props = {
  /** 只显示不响应鼠标（编辑模式“改内容”组）。 */
  passive?: boolean;
  page: number;
  vp: Viewport & { scale: number };
  annots: Annot[];
  tool: Tool;
  color: string;
  strokeWidth: number;
  fontSize: number;
  stampText: string;
  placement: Placement;
  selectedId: string | null;
  editingId: string | null;
  onSelect: (id: string | null) => void;
  onEdit: (id: string | null) => void;
  onCreate: (annot: Annot) => void;
  onUpdate: (annot: Annot) => void;
  onRemove: (id: string) => void;
  onPlaced: () => void;
};

type Drag =
  | { kind: "move" | "resize"; id: string; x0: number; y0: number; dx: number; dy: number }
  | { kind: "draw"; x0: number; y0: number; x: number; y: number; path: number[] };

const DRAW_TOOLS: Tool[] = ["freetext", "note", "ink", "square", "arrow", "stamp", "signature"];
const RESIZABLE = new Set<Annot["type"]>(["freetext", "square", "stamp", "signature"]);

export function PageOverlay(props: Props) {
  const { page, vp, annots, tool, color, strokeWidth, fontSize, stampText, placement, selectedId, editingId } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const s = vp.scale;
  const drawing = !props.passive && DRAW_TOOLS.includes(tool) && (tool !== "signature" || Boolean(placement));

  const local = (event: React.PointerEvent) => {
    const box = rootRef.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const box = (x: number, y: number, w: number, h: number) => viewToRect(vp, { x: Math.min(x, vp.width - w), y: Math.min(y, vp.height - h), w, h });

  function onPointerDown(event: React.PointerEvent) {
    if (!drawing || event.button !== 0 || event.target !== rootRef.current) return;
    const p = local(event);
    event.preventDefault();
    props.onSelect(null);
    const id = newId();
    if (tool === "freetext") {
      const annot: Annot = { id, page, type: "freetext", color, fontSize, text: "", rect: box(p.x, p.y, 180 * s, (fontSize * 1.25 * 2 + 4) * s) };
      props.onCreate(annot); props.onSelect(id); props.onEdit(id); props.onPlaced();
    } else if (tool === "note") {
      props.onCreate({ id, page, type: "note", color, text: "", rect: box(p.x - 10 * s, p.y - 10 * s, 20 * s, 20 * s) });
      props.onSelect(id); props.onEdit(id); props.onPlaced();
    } else if (tool === "stamp") {
      props.onCreate({ id, page, type: "stamp", color, text: stampText || "已审核", rect: box(p.x - 70 * s, p.y - 24 * s, 140 * s, 48 * s) });
      props.onSelect(id); props.onPlaced();
    } else if (tool === "signature" && placement) {
      const w = 160 * s;
      const h = w / placement.ratio;
      props.onCreate({ id, page, type: "signature", color, image: placement.image, ratio: placement.ratio, rect: box(p.x - w / 2, p.y - h / 2, w, h) });
      props.onSelect(id); props.onPlaced();
    } else {
      rootRef.current!.setPointerCapture(event.pointerId);
      setDrag({ kind: "draw", x0: p.x, y0: p.y, x: p.x, y: p.y, path: [p.x, p.y] });
    }
  }
  function onPointerMove(event: React.PointerEvent) {
    if (!drag) return;
    const p = local(event);
    if (drag.kind === "draw") {
      const last = drag.path.slice(-2);
      const path = tool === "ink" && Math.hypot(p.x - last[0], p.y - last[1]) > 1.5 ? [...drag.path, p.x, p.y] : drag.path;
      setDrag({ ...drag, x: p.x, y: p.y, path });
    } else {
      setDrag({ ...drag, dx: p.x - drag.x0, dy: p.y - drag.y0 });
    }
  }
  function onPointerUp() {
    if (!drag) return;
    setDrag(null);
    if (drag.kind === "draw") {
      const { x0, y0, x, y } = drag;
      const id = newId();
      if (tool === "ink" && drag.path.length >= 4) {
        const path: number[] = [];
        for (let i = 0; i + 1 < drag.path.length; i += 2) path.push(...vp.convertToPdfPoint(drag.path[i], drag.path[i + 1]));
        props.onCreate({ id, page, type: "ink", color, width: strokeWidth, paths: [path] });
      } else if (tool === "square" && Math.abs(x - x0) > 4 && Math.abs(y - y0) > 4) {
        props.onCreate({ id, page, type: "square", color, width: strokeWidth, rect: viewToRect(vp, { x: Math.min(x, x0), y: Math.min(y, y0), w: Math.abs(x - x0), h: Math.abs(y - y0) }) });
      } else if (tool === "arrow" && Math.hypot(x - x0, y - y0) > 8) {
        props.onCreate({ id, page, type: "arrow", color, width: strokeWidth, points: [...vp.convertToPdfPoint(x0, y0), ...vp.convertToPdfPoint(x, y)] });
      }
      return;
    }
    const annot = annots.find((item) => item.id === drag.id);
    if (!annot || (!drag.dx && !drag.dy)) return;
    props.onUpdate(applyDrag(annot, drag, vp));
  }
  function startMove(event: React.PointerEvent, annot: Annot, kind: "move" | "resize") {
    if (props.passive || tool !== "select" || event.button !== 0 || editingId === annot.id) return;
    event.stopPropagation();
    event.preventDefault();
    props.onSelect(annot.id);
    rootRef.current!.setPointerCapture(event.pointerId);
    const p = local(event);
    setDrag({ kind, id: annot.id, x0: p.x, y0: p.y, dx: 0, dy: 0 });
  }

  const shown = annots.map((annot) => (drag && drag.kind !== "draw" && drag.id === annot.id ? applyDrag(annot, drag, vp) : annot));
  const pt = (x: number, y: number) => vp.convertToViewportPoint(x, y);
  const interactive = !props.passive && tool === "select";

  return (
    <div ref={rootRef} className={`dbx-annot-layer${drawing ? " drawing" : ""}${interactive ? " selecting" : ""}${props.passive ? " passive" : ""}`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setDrag(null)}>
      <svg className="dbx-annot-svg" width={vp.width} height={vp.height} viewBox={`0 0 ${vp.width} ${vp.height}`}>
        {shown.map((annot) => {
          const pick = { onPointerDown: (event: React.PointerEvent) => startMove(event, annot, "move"), className: "dbx-annot-hit" };
          if (annot.type === "highlight" || annot.type === "underline" || annot.type === "strikeout") {
            return <g key={annot.id} {...pick}>{annot.quads.map((q, index) => {
              const [ul, ur, ll, lr] = [pt(q[0], q[1]), pt(q[2], q[3]), pt(q[4], q[5]), pt(q[6], q[7])];
              if (annot.type === "highlight") return <polygon key={index} points={[ul, ur, lr, ll].map((v) => v.join(",")).join(" ")} fill={annot.color} fillOpacity={0.4} style={{ mixBlendMode: "multiply" }} />;
              const ratio = annot.type === "underline" ? 0.08 : 0.5;
              const a = [ll[0] + (ul[0] - ll[0]) * ratio, ll[1] + (ul[1] - ll[1]) * ratio];
              const b = [lr[0] + (ur[0] - lr[0]) * ratio, lr[1] + (ur[1] - lr[1]) * ratio];
              const thick = Math.max(1, Math.hypot(ul[0] - ll[0], ul[1] - ll[1]) / 14);
              return <g key={index}><polygon points={[ul, ur, lr, ll].map((v) => v.join(",")).join(" ")} fill="transparent" /><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={annot.color} strokeWidth={thick} /></g>;
            })}</g>;
          }
          if (annot.type === "ink") return <g key={annot.id} {...pick}>{annot.paths.map((path, index) => <polyline key={index} points={pairs(path).map(([x, y]) => pt(x, y).join(",")).join(" ")} fill="none" stroke={annot.color} strokeWidth={annot.width * s} strokeLinecap="round" strokeLinejoin="round" />)}<polyline points={annot.paths.flatMap((path) => pairs(path).map(([x, y]) => pt(x, y).join(","))).join(" ")} fill="none" stroke="transparent" strokeWidth={Math.max(10, annot.width * s + 8)} /></g>;
          if (annot.type === "square") { const r = rectToView(vp, annot.rect); const w = annot.width * s; return <rect key={annot.id} {...pick} x={r.x + w / 2} y={r.y + w / 2} width={Math.max(1, r.w - w)} height={Math.max(1, r.h - w)} fill="transparent" stroke={annot.color} strokeWidth={w} />; }
          if (annot.type === "arrow") {
            const [a, b] = [pt(annot.points[0], annot.points[1]), pt(annot.points[2], annot.points[3])];
            const head = arrowHead(a, b, Math.max(8, annot.width * 4) * s);
            return <g key={annot.id} {...pick}><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="transparent" strokeWidth={12} /><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={annot.color} strokeWidth={annot.width * s} strokeLinecap="round" /><polyline points={head} fill="none" stroke={annot.color} strokeWidth={annot.width * s} strokeLinecap="round" strokeLinejoin="round" /></g>;
          }
          return null;
        })}
        {drag?.kind === "draw" && tool === "ink" ? <polyline points={pairs(drag.path).map((v) => v.join(",")).join(" ")} fill="none" stroke={color} strokeWidth={strokeWidth * s} strokeLinecap="round" strokeLinejoin="round" /> : null}
        {drag?.kind === "draw" && tool === "square" ? <rect x={Math.min(drag.x, drag.x0)} y={Math.min(drag.y, drag.y0)} width={Math.abs(drag.x - drag.x0)} height={Math.abs(drag.y - drag.y0)} fill="none" stroke={color} strokeWidth={strokeWidth * s} /> : null}
        {drag?.kind === "draw" && tool === "arrow" ? <g><line x1={drag.x0} y1={drag.y0} x2={drag.x} y2={drag.y} stroke={color} strokeWidth={strokeWidth * s} /><polyline points={arrowHead([drag.x0, drag.y0], [drag.x, drag.y], Math.max(8, strokeWidth * 4) * s)} fill="none" stroke={color} strokeWidth={strokeWidth * s} /></g> : null}
      </svg>
      {shown.map((annot) => {
        if (annot.type === "freetext") {
          const r = rectToView(vp, annot.rect);
          const style = { left: r.x, top: r.y, width: r.w, height: r.h, color: annot.color, fontSize: annot.fontSize * s, padding: 2 * s };
          if (editingId === annot.id) {
            return <textarea key={annot.id} className="dbx-annot-freetext editing" style={style} autoFocus defaultValue={annot.text} placeholder="输入文字"
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") (event.currentTarget as HTMLTextAreaElement).blur(); }}
              onBlur={(event) => { const text = event.currentTarget.value; props.onEdit(null); if (!text.trim()) props.onRemove(annot.id); else if (text !== annot.text) props.onUpdate({ ...annot, text }); }} />;
          }
          return <div key={annot.id} className="dbx-annot-freetext dbx-annot-hit" style={style} onPointerDown={(event) => startMove(event, annot, "move")} onDoubleClick={() => tool === "select" && props.onEdit(annot.id)}>{annot.text}</div>;
        }
        if (annot.type === "stamp") {
          const r = rectToView(vp, annot.rect);
          return <div key={annot.id} className="dbx-annot-stamp dbx-annot-hit" style={{ left: r.x, top: r.y, width: r.w, height: r.h, color: annot.color, borderColor: annot.color, borderWidth: Math.max(1.5, r.h * 0.06), fontSize: Math.min(r.h * 0.5, (r.w * 0.8) / Math.max(1, annot.text.length)) }} onPointerDown={(event) => startMove(event, annot, "move")}>{annot.text}</div>;
        }
        if (annot.type === "signature") {
          const r = rectToView(vp, annot.rect);
          return <img key={annot.id} className="dbx-annot-signature dbx-annot-hit" src={annot.image} alt="签名" draggable={false} style={{ left: r.x, top: r.y, width: r.w, height: r.h }} onPointerDown={(event) => startMove(event, annot, "move")} />;
        }
        if (annot.type === "note") {
          const r = rectToView(vp, annot.rect);
          return <div key={annot.id} className="dbx-annot-note-wrap" style={{ left: r.x, top: r.y }}>
            <svg className="dbx-annot-note dbx-annot-hit" width={r.w} height={r.h} viewBox="0 0 20 20" onPointerDown={(event) => startMove(event, annot, "move")} onDoubleClick={() => tool === "select" && props.onEdit(annot.id)}>
              <path d="M1 19 L19 19 L19 6 L14 1 L1 1 Z" fill={annot.color} stroke="#5a4d1a" strokeWidth="0.8" />
              <path d="M14 1 L14 6 L19 6 M4 9 L12 9 M4 12 L15 12 M4 15 L15 15" fill="none" stroke="#5a4d1a" strokeWidth="0.8" />
            </svg>
            {editingId === annot.id ? <textarea className="dbx-annot-note-editor" autoFocus defaultValue={annot.text} placeholder="便签内容" onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") (event.currentTarget as HTMLTextAreaElement).blur(); }}
              onBlur={(event) => { const text = event.currentTarget.value; props.onEdit(null); if (text !== annot.text) props.onUpdate({ ...annot, text }); }} />
              : selectedId === annot.id && annot.text ? <div className="dbx-annot-note-tip">{annot.text}</div> : null}
          </div>;
        }
        return null;
      })}
      {shown.filter((annot) => annot.id === selectedId && editingId !== annot.id).map((annot) => {
        const r = annotViewBox(annot, vp);
        return <div key="sel" className="dbx-annot-selection" style={{ left: r.x - 3, top: r.y - 3, width: r.w + 6, height: r.h + 6 }}>
          {RESIZABLE.has(annot.type) && tool === "select" ? <i className="dbx-annot-handle" title="拖动调整大小" onPointerDown={(event) => startMove(event, annot, "resize")} /> : null}
        </div>;
      })}
    </div>
  );
}

function pairs(values: number[]) {
  const out: number[][] = [];
  for (let i = 0; i + 1 < values.length; i += 2) out.push([values[i], values[i + 1]]);
  return out;
}

function arrowHead(a: number[], b: number[], size: number) {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const left = [b[0] - size * Math.cos(angle - 0.5), b[1] - size * Math.sin(angle - 0.5)];
  const right = [b[0] - size * Math.cos(angle + 0.5), b[1] - size * Math.sin(angle + 0.5)];
  return [left, b, right].map((v) => v.join(",")).join(" ");
}

function applyDrag(annot: Annot, drag: Extract<Drag, { kind: "move" | "resize" }>, vp: Viewport): Annot {
  if (drag.kind === "move") return moveAnnot(annot, vp, drag.dx, drag.dy);
  if (!("rect" in annot)) return annot;
  const r = rectToView(vp, annot.rect);
  let w = Math.max(16, r.w + drag.dx);
  let h = Math.max(12, r.h + drag.dy);
  if (annot.type === "signature") h = w / (annot as SignatureAnnot).ratio;
  if (annot.type === "stamp") { const ratio = r.w / Math.max(1, r.h); h = w / ratio; }
  // 不超出页面
  const scale = Math.min(1, (vp.width - r.x) / w, (vp.height - r.y) / h);
  if (annot.type === "signature" || annot.type === "stamp") { w *= scale; h *= scale; } else { w = Math.min(w, vp.width - r.x); h = Math.min(h, vp.height - r.y); }
  return { ...annot, rect: normRect(viewToRect(vp, { x: r.x, y: r.y, w, h })) } as Annot;
}
