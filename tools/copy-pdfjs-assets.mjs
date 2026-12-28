// 把 PDF.js 运行时资源（CMap、标准字体、wasm 解码器）从 node_modules 复制到 public/pdfjs/，随前端离线打包。
// 只复制阅读需要的部分：不带 quickjs（PDF 内脚本）和 *_nowasm_fallback.js（WebView2 支持 wasm）。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "pdfjs-dist");
const target = join(root, "public", "pdfjs");
if (!existsSync(source)) throw new Error("未找到 node_modules/pdfjs-dist，请先运行 npm install");
rmSync(target, { recursive: true, force: true });
mkdirSync(join(target, "wasm"), { recursive: true });
cpSync(join(source, "cmaps"), join(target, "cmaps"), { recursive: true });
cpSync(join(source, "standard_fonts"), join(target, "standard_fonts"), { recursive: true });
cpSync(join(source, "iccs"), join(target, "iccs"), { recursive: true });
for (const name of readdirSync(join(source, "wasm"))) {
  if (name.endsWith(".wasm") && !name.startsWith("quickjs")) copyFileSync(join(source, "wasm", name), join(target, "wasm", name));
  if (name.startsWith("LICENSE")) copyFileSync(join(source, "wasm", name), join(target, "wasm", name));
}
copyFileSync(join(source, "LICENSE"), join(target, "LICENSE"));
console.log("PDF.js 资源已复制到 public/pdfjs/");
