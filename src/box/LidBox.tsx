// 会开合的盒子标志：文件拖到上面时打开盖子，放下时一张纸落进去。
// 四片盖子逐帧重画，直接改 SVG，不经过 React。
import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from "react";
import { reducedMotion } from "../paper/motion";

export type LidBoxHandle = {
  /** 盖子转到指定的开度，0 关 1 开 */
  lid: (open: number, ms: number) => Promise<void>;
  /** 一张纸落进盒子 */
  fall: () => Promise<void>;
};

// 每片盖子：合页两端、盖子边的方向、完全打开的角度
const FLAPS = [[200, 332, 512, 151, 156, 91, 118], [512, 151, 824, 332, -156, 91, 118], [200, 332, 512, 515, 156, -91, 163], [512, 515, 824, 332, -156, -91, 163]] as const;

export const LidBox = forwardRef<LidBoxHandle, { className?: string }>(function LidBox({ className = "" }, ref) {
  const svg = useRef<SVGSVGElement>(null);
  const clip = useId();
  const open = useRef(0);
  const frame = useRef(0);

  function draw() {
    svg.current?.querySelectorAll<SVGPathElement>(".flap").forEach((flap, index) => {
      const [x1, y1, x2, y2, dx, dy, limit] = FLAPS[index];
      const angle = (limit * open.current * Math.PI) / 180;
      const x = dx * Math.cos(angle), y = dy * Math.cos(angle) - 181 * Math.sin(angle);
      flap.setAttribute("d", `M${x1} ${y1}L${x2} ${y2}L${x2 + x} ${y2 + y}L${x1 + x} ${y1 + y}Z`);
      flap.style.fillOpacity = open.current < 0.02 ? "0" : "1";
    });
  }

  function run(ms: number, step: (progress: number) => void) {
    cancelAnimationFrame(frame.current);
    if (reducedMotion() || document.hidden) { step(1); return Promise.resolve(); }
    return new Promise<void>((resolve) => {
      let start = 0;
      const tick = (now: number) => {
        start ||= now;
        const progress = Math.min(1, (now - start) / ms);
        step(progress);
        if (progress < 1) frame.current = requestAnimationFrame(tick);
        else resolve();
      };
      frame.current = requestAnimationFrame(tick);
    });
  }

  useEffect(() => { draw(); return () => cancelAnimationFrame(frame.current); }, []);
  useImperativeHandle(ref, () => ({
    lid(to, ms) {
      const from = open.current;
      return run(ms, (progress) => { open.current = from + (to - from) * (1 - (1 - progress) ** 3); draw(); });
    },
    fall() {
      const sheet = svg.current?.querySelector(".sheet");
      return run(300, (progress) => {
        const eased = progress * progress;
        sheet?.setAttribute("opacity", progress < 1 ? "1" : "0");
        sheet?.setAttribute("transform", `translate(512 ${-260 + eased * 1000}) rotate(${-10 * (1 - eased)})`);
      });
    },
  }), []);

  return (
    <svg ref={svg} className={`lid-box ${className}`} viewBox="100 80 824 864" aria-hidden="true">
      <clipPath id={clip}><path d="M-900-3000H1900V332H824L512 515 200 332H-900Z" /></clipPath>
      <path className="flap" /><path className="flap" />
      <path className="edge" d="M512 515 200 332 512 151 824 332Z" />
      <g clipPath={`url(#${clip})`}><g className="sheet" opacity="0"><path fill="#f4f3ee" d="M-150-190H70L150-110V190H-150Z" /><path stroke="#8f8d86" strokeWidth="30" d="M-85-40H60M-85 40H85M-85 120H20" /></g></g>
      <path className="edge" d="M200 332v300c0 34 18 66 47 83l265 158 265-158c29-17 47-49 47-83V332M512 515v358" />
      <path className="flap" /><path className="flap" />
    </svg>
  );
});
