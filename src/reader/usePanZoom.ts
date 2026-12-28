// v0.7.4 看页面：抓手平移与以鼠标为中心的连续缩放，用于所有基于 PDFViewer 的页面区（阅读、编辑、结果预览）。
// - 抓手：H 键或按钮切换；按住空格临时使用（空格单按仍向下翻一屏）；鼠标中键任何时候都能拖动。
// - 缩放：Ctrl + 滚轮 / 触控板双指捏合，以鼠标位置为中心，10%–800%。
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

const isTyping = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable));
};

type Args = {
  containerRef: RefObject<HTMLDivElement | null>;
  getViewer: () => PDFViewer | null;
  /** 键盘快捷键（H、空格）是否生效：外壳里只在当前文档界面可见时生效。 */
  keys: boolean;
};

export function usePanZoom({ containerRef, getViewer, keys }: Args) {
  const [hand, setHand] = useState(false);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const spaceUsed = useRef(false);
  const handRef = useRef(false);
  const spaceRef = useRef(false);
  handRef.current = hand;
  spaceRef.current = space;

  /** 以客户区坐标 origin 为中心把缩放乘以 factor；不传 origin 时以页面区中心为准。 */
  const zoomBy = useCallback((factor: number, origin?: [number, number]) => {
    const viewer = getViewer();
    const container = containerRef.current;
    if (!viewer?.pagesCount || !container) return;
    const current = viewer.currentScale;
    const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
    if (Math.abs(target - current) < 1e-4) return;
    const box = container.getBoundingClientRect();
    viewer.updateScale({ scaleFactor: target / current, origin: origin ?? [box.left + box.width / 2, box.top + box.height / 2], drawingDelay: 250 });
  }, [containerRef, getViewer]);

  // Ctrl + 滚轮 / 双指捏合（Chromium 把捏合报告为带 ctrlKey 的 wheel 事件，delta 小而连续）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
      // 鼠标滚轮一格（约 100）按 1.15 倍；触控板的小增量按指数连续缩放
      const factor = Math.abs(delta) >= 50 ? (delta < 0 ? 1.15 : 1 / 1.15) : Math.exp(-delta * 0.01);
      zoomBy(factor, [event.clientX, event.clientY]);
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [containerRef, zoomBy]);

  // 拖动平移：抓手 / 空格 + 左键，或任何时候的中键。捕获阶段处理，抢在文字层与标注层之前。
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let drag: { id: number; x: number; y: number; left: number; top: number } | null = null;
    const onDown = (event: PointerEvent) => {
      const grab = event.button === 1 || (event.button === 0 && (handRef.current || spaceRef.current));
      if (!grab) return;
      event.preventDefault();
      event.stopPropagation();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: container.scrollLeft, top: container.scrollTop };
      container.setPointerCapture(event.pointerId);
      spaceUsed.current = true;
      setPanning(true);
      window.getSelection()?.removeAllRanges();
    };
    const onMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      event.preventDefault();
      event.stopPropagation();
      container.scrollLeft = drag.left - (event.clientX - drag.x);
      container.scrollTop = drag.top - (event.clientY - drag.y);
    };
    const onUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      event.stopPropagation();
      drag = null;
      setPanning(false);
      if (container.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId);
    };
    // 中键默认会进入浏览器的自动滚动模式，要拦掉
    const onAux = (event: MouseEvent) => { if (event.button === 1) event.preventDefault(); };
    container.addEventListener("pointerdown", onDown, true);
    container.addEventListener("pointermove", onMove, true);
    container.addEventListener("pointerup", onUp, true);
    container.addEventListener("pointercancel", onUp, true);
    container.addEventListener("mousedown", onAux, true);
    return () => {
      container.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("pointermove", onMove, true);
      container.removeEventListener("pointerup", onUp, true);
      container.removeEventListener("pointercancel", onUp, true);
      container.removeEventListener("mousedown", onAux, true);
    };
  }, [containerRef]);

  // H 切换抓手；按住空格临时抓手（松开时若没拖动过，按原习惯向下翻一屏）
  useEffect(() => {
    if (!keys) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector(".reader-modal-layer, .modal-layer")) return;
      if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat && !spaceRef.current) { spaceUsed.current = false; setSpace(true); }
      } else if (event.key.toLowerCase() === "h" && !event.repeat) {
        event.preventDefault();
        setHand((value) => !value);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !spaceRef.current) return;
      setSpace(false);
      const container = containerRef.current;
      if (!spaceUsed.current && container && !isTyping(event.target)) container.scrollBy({ top: (event.shiftKey ? -1 : 1) * container.clientHeight * 0.9, behavior: "smooth" });
    };
    const onBlur = () => setSpace(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => { window.removeEventListener("keydown", onKeyDown); window.removeEventListener("keyup", onKeyUp); window.removeEventListener("blur", onBlur); };
  }, [keys, containerRef]);

  const grabbing = hand || space;
  return { hand, setHand, zoomBy, grabClass: panning ? " is-panning" : grabbing ? " is-grab" : "" };
}
