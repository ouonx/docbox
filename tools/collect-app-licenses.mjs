// 收集编译进主程序的 Rust 组件和前端组件的许可文本。
// 用法：node tools/collect-app-licenses.mjs <输出目录>，由 tools/build-sidecar.ps1 调用。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = process.argv[2];
if (!output) throw new Error("缺少输出目录");
mkdirSync(output, { recursive: true });
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)/i;

const texts = (folder) => existsSync(folder)
  ? readdirSync(folder, { withFileTypes: true }).filter((item) => item.isFile() && LICENSE_FILE.test(item.name)).map((item) => readFileSync(join(folder, item.name), "utf8").trim())
  : [];

function write(name, title, items) {
  const groups = new Map();
  for (const item of items) for (const text of item.texts) groups.set(text, [...(groups.get(text) ?? []), item.name]);
  const list = items.map((item) => `${item.name}\t${item.license}\t${item.url}`).join("\n");
  const bodies = [...groups].map(([text, names]) => `${"=".repeat(72)}\n适用于：${names.join("、")}\n\n${text}`).join("\n\n");
  writeFileSync(join(output, name), `${title}\n\n${list}\n\n${bodies}\n`, "utf8");
  const without = items.filter((item) => !item.texts.length).map((item) => item.name);
  console.log(`${name}：${items.length} 个组件，${groups.size} 份许可文本${without.length ? `；包内没有许可文件的：${without.join("、")}` : ""}`);
}

// Rust：只算 Windows 成品会用到的依赖，不含构建期依赖。
const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", "x86_64-pc-windows-msvc"], { cwd: join(root, "src-tauri"), encoding: "utf8", maxBuffer: 1 << 28 }));
const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
const used = new Set();
const queue = [metadata.resolve.root];
while (queue.length) {
  const id = queue.pop();
  if (used.has(id)) continue;
  used.add(id);
  for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((kind) => kind.kind === null)) queue.push(dep.pkg);
}
used.delete(metadata.resolve.root);
write("rust-crates.txt", "DocBox 主程序使用的 Rust 组件", metadata.packages.filter((item) => used.has(item.id)).sort((a, b) => a.name.localeCompare(b.name)).map((item) => ({
  name: `${item.name} ${item.version}`, license: item.license ?? "见许可文件", url: item.repository ?? `https://crates.io/crates/${item.name}`, texts: texts(dirname(item.manifest_path)),
})));

// 前端：package-lock.json 里非开发、非可选的依赖。
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
write("npm-packages.txt", "DocBox 界面使用的前端组件", Object.entries(lock.packages).filter(([path, item]) => path && !item.dev && !item.optional).map(([path, item]) => ({
  name: `${path.replace(/^.*node_modules\//, "")} ${item.version}`, license: item.license ?? "见许可文件", url: `https://www.npmjs.com/package/${path.replace(/^.*node_modules\//, "")}`, texts: texts(join(root, path)),
})));
