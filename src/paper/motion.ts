// 需要按元素位置计算的动画。简单的状态变化都用 CSS transition。
export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const EASE = "cubic-bezier(.2, 0, 0, 1)";

type Point = [number, number];
const polygon = (points: Point[]) => `polygon(${points.map(([x, y]) => `${x.toFixed(1)}% ${y.toFixed(1)}%`).join(",")})`;

const CREASES: [string, number][] = [
  ["10,20 52,38 34,62", 0.2], ["52,38 92,24 70,58", 0.08], ["34,62 52,38 70,58 56,82", 0.28], ["5,55 34,62 20,90", 0.12],
  ["70,58 95,62 78,92 56,82", 0.18], ["34,62 56,82 30,96", 0.34], ["30,5 70,8 52,38", 0.05],
];

/** 把纸揉成一团，抛到文件夹后面。用克隆的节点播放，不影响界面状态。 */
export function tossPaper(stage: HTMLElement) {
  const paper = stage.querySelector<HTMLElement>(".demo-paper");
  if (!paper || !stage.parentElement) return;
  const layer = stage.cloneNode(false) as HTMLElement;
  layer.classList.add("tossed");
  const copy = paper.cloneNode(true) as HTMLElement;
  copy.dataset.act = "";
  layer.append(copy);
  stage.parentElement.append(layer);
  const done = () => layer.remove();
  if (reducedMotion()) { copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: "both" }).finished.then(done, done); return; }

  const width = paper.offsetWidth, height = paper.offsetHeight, radius = width * 0.4;
  const flat: Point[] = [], bent: Point[] = [], ball: Point[] = [];
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2 + Math.PI / 4, x = Math.cos(angle), y = Math.sin(angle), edge = Math.max(Math.abs(x), Math.abs(y));
    const rough = [1, 0.86, 0.97, 0.82, 1, 0.9, 0.8, 0.98][i % 8];
    flat.push([50 + (x / edge) * 50, 50 + (y / edge) * 50]);
    bent.push([50 + (x / edge) * (i % 2 ? 47 : 35), 50 + (y / edge) * (i % 2 ? 34 : 46)]);
    ball.push([50 + ((x * radius * rough) / width) * 100, 50 + ((y * radius * rough) / height) * 100]);
  }
  copy.insertAdjacentHTML("beforeend", `<svg class="paper-creases" viewBox="0 0 100 100" preserveAspectRatio="none">${CREASES.map(([points, shade]) => `<polygon points="${points}" fill="#3b382f" fill-opacity="${shade}" stroke="#77736a" stroke-opacity=".5" stroke-width=".7"/>`).join("")}</svg>`);
  copy.querySelector(".paper-creases")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, fill: "both" });
  copy.animate([
    { clipPath: polygon(flat), transform: "none" },
    { clipPath: polygon(bent), transform: "scale(.66) rotate(-7deg)", offset: 0.45 },
    { clipPath: polygon(ball), transform: "scale(.3) rotate(16deg)" },
  ], { duration: 320, easing: "ease-in-out", fill: "both" });
  const reach = Math.min(620, stage.parentElement.offsetWidth * 0.52);
  copy.animate([{ rotate: "0deg" }, { rotate: "420deg" }], { duration: 620, delay: 300, easing: "linear", fill: "both" });
  layer.animate([
    { translate: "0 0", easing: "cubic-bezier(.2, .6, .5, 1)" },
    { translate: `${reach * 0.45}px -120px`, offset: 0.42, easing: "cubic-bezier(.5, 0, .8, .5)" },
    { translate: `${reach}px 420px` },
  ], { duration: 620, delay: 300, fill: "both" }).finished.then(done, done);
}

/** 从首页点开文件夹时记下它的位置，分类页从这里撑开；只用一次。 */
let origin: DOMRect | null = null;
export const rememberFolder = (rect: DOMRect | null) => { origin = rect; };
export const takeFolder = () => { const rect = origin; origin = null; return rect; };
