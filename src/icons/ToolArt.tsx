// 工具图标：每个都画出“纸在做什么”。后面一层淡、前面一层实，指到时两层按动作错开（样式见 paper.css）。
import type { ToolId } from "../product";

const page = (x: number, y: number, w: number, h: number, c: string) =>
  `<path class="${c}" d="M${x + 2.5} ${y}h${w - 8.5}l6 6v${h - 8.5}a2.5 2.5 0 0 1-2.5 2.5h-${w - 5}a2.5 2.5 0 0 1-2.5-2.5v-${h - 5}a2.5 2.5 0 0 1 2.5-2.5z"/>`;
const lines = (x: number, y: number, n: number, w: number, c = "ink") =>
  Array.from({ length: n }, (_, i) => `<path class="${c}" d="M${x} ${y + i * 4.5}h${i === n - 1 ? w * 0.6 : w}"/>`).join("");
const mark = (x: number, y: number, label: string, c: string) => label === "img"
  ? `<path class="${c}" d="M${x - 6} ${y + 5}l4.5-7 3 4 2-2.5 3.5 5.5z"/><circle class="${c}" cx="${x + 3.5}" cy="${y - 3.5}" r="1.6"/>`
  : `<text class="${c}" x="${x}" y="${y + 4.2}">${label}</text>`;
const tile = (x: number, y: number, label: string, front = false) =>
  `<rect class="${front ? "solid" : "dim"}" x="${x}" y="${y}" width="20" height="20" rx="4"/>${mark(x + 10, y + 10, label, front ? "on-solid" : "on-dim")}`;
type Move = "in" | "out" | "scan" | "apart" | "updown" | "press";
const art = (back: string, front: string, move: Move) => ({ body: `<g class="back">${back}</g><g class="front">${front}</g>`, move });
const toPdf = (label: string) => art(tile(3, 3, label), page(16, 11, 20, 26, "solid") + lines(20, 21, 3, 11), "in");
const fromPdf = (label: string) => art(page(4, 3, 20, 26, "dim") + lines(8, 13, 2, 11, "line"), tile(17, 17, label, true), "out");
const read = (label: string) => art(page(4, 3, 20, 26, "dim") + '<path class="line beam" d="M1 15h26"/>', tile(17, 17, label, true), "scan");
const lock = (open: boolean) => `<path class="line bold" d="M22 26v-4a4.5 4.5 0 0 1 ${open ? "8.7-1.5" : "9 0v4"}"/><rect class="solid" x="18" y="25" width="17" height="12" rx="3"/><path class="ink" d="M26.5 29.5v3"/>`;

const ART: Record<ToolId, { body: string; move: Move }> = {
  "mixed-pdf": art(tile(1, 6, "") + tile(6, 2, "W"), page(17, 11, 20, 26, "solid") + lines(21, 21, 3, 11), "in"),
  "batch-pdf": art('<path class="dim" d="M2 9a3 3 0 0 1 3-3h7l3 3h11a3 3 0 0 1 3 3v13a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z"/>', page(18, 13, 18, 24, "solid") + lines(22, 23, 2, 9), "in"),
  "word-pdf": toPdf("W"), "ppt-pdf": toPdf("P"), "sheet-pdf": toPdf("X"), "text-pdf": toPdf("T"), "html-pdf": toPdf("&lt;&gt;"), "images-pdf": toPdf("img"),
  "scan-pdf": art(page(10, 7, 20, 26, "solid") + lines(14, 17, 3, 11), '<path class="line bold" d="M4 11V4h7M29 4h7v7M36 29v7h-7M11 36H4v-7"/>', "scan"),
  "pdf-word": fromPdf("W"), "pdf-excel": fromPdf("X"), "pdf-ppt": fromPdf("P"), "pdf-text": fromPdf("T"), "pdf-markdown": fromPdf("M"), "pdf-images": fromPdf("img"),
  "ocr-text": read("T"), "ocr-markdown": read("M"), "ocr-word": read("W"),
  "ocr-searchable": art(page(4, 3, 22, 29, "dim") + lines(8, 14, 3, 13, "line"), '<circle class="solid" cx="26" cy="25" r="7"/><path class="line bold" d="M31 30l5 5"/><circle class="on-solid" cx="26" cy="25" r="3.5"/>', "out"),
  "read-pdf": art('<path class="dim" d="M19 9C14 6 8 6 3 8v24c5-2 11-2 16 1z"/>', '<path class="solid" d="M21 9c5-3 11-3 16-1v24c-5-2-11-2-16 1z"/><path class="ink" d="M25 15c3-1 5-1 8-.5M25 20c3-1 5-1 8-.5"/>', "apart"),
  "merge-pdf": art(page(3, 4, 19, 25, "dim") + lines(7, 14, 2, 9, "line"), page(18, 11, 19, 25, "solid") + lines(22, 21, 2, 10), "in"),
  "split-pdf": art('<path class="dim" d="M9 3h16l6 6v8H9z"/>', '<path class="solid" d="M9 23h22v12a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2z"/><path class="ink" d="M14 30h12"/>', "updown"),
  "organize-pdf": art(page(3, 3, 15, 16, "dim") + page(22, 21, 15, 16, "dim"), page(22, 3, 15, 16, "solid") + page(3, 21, 15, 16, "solid"), "in"),
  "compress-pdf": art('<path class="line bold" d="M20 2v8M16.5 7l3.5 3.5L23.5 7M20 38v-8M16.5 33l3.5-3.5 3.5 3.5"/>', '<rect class="solid" x="7" y="14" width="26" height="12" rx="2.5"/><path class="ink" d="M12 20h16"/>', "press"),
  "stamp-pdf": art(page(4, 3, 24, 31, "dim") + lines(8, 13, 2, 13, "line"), '<g transform="rotate(-14 24 26)"><rect class="solid" x="11" y="19" width="26" height="13" rx="3"/><path class="ink" d="M16 25.5h16"/></g>', "press"),
  "encrypt-pdf": art(page(4, 3, 22, 29, "dim") + lines(8, 13, 2, 12, "line"), lock(false), "press"),
  "decrypt-pdf": art(page(4, 3, 22, 29, "dim") + lines(8, 13, 2, 12, "line"), lock(true), "out"),
};

export function ToolArt({ id, size = 40 }: { id: ToolId; size?: number }) {
  const { body, move } = ART[id];
  return <svg className={`tool-art art-${move}`} viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" dangerouslySetInnerHTML={{ __html: body }} />;
}
