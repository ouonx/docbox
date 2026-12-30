// 弹窗、抽屉、结果提示共用的外层：出现时淡入，关掉时用一份副本淡出，关闭逻辑不用等动画。
import { useLayoutEffect, useRef, type HTMLAttributes } from "react";

const LEAVE_MS = 220;

export function Layer({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    return () => {
      const root = node.closest(".docbox-app");
      const copy = node.cloneNode(true) as HTMLElement;
      // 克隆出来的画布是空的，把内容补上
      const canvases = node.querySelectorAll("canvas");
      copy.querySelectorAll("canvas").forEach((canvas, index) => { if (canvases[index].width && canvases[index].height) canvas.getContext("2d")?.drawImage(canvases[index], 0, 0); });
      copy.querySelectorAll("video, iframe").forEach((element) => element.remove());
      [copy, ...copy.querySelectorAll("[id]")].forEach((element) => element.removeAttribute("id"));
      ["role", "aria-modal", "aria-live", "aria-labelledby"].forEach((name) => copy.removeAttribute(name));
      copy.inert = true;
      copy.classList.add("leaving");
      queueMicrotask(() => {
        if (node.isConnected || !root?.isConnected) return;
        root.append(copy);
        window.setTimeout(() => copy.remove(), LEAVE_MS);
      });
    };
  }, []);
  return <div ref={ref} className={`layer ${className}`} {...props} />;
}
