# 界面图标

- `material/`：Material Symbols Outlined，字重 400，取自 npm 包 `@material-symbols/svg-400@0.48.3`，只保留界面实际用到的图标（UI 期删去未用的 check_circle、ios_share、remove；0.7.4 加入抓手、字形、对齐、形状等 10 个）。
- 许可：Apache-2.0，全文见 `LICENSE-material-symbols.txt`。
- 处理：去掉固定的 48px 宽高，加了 `fill="currentColor"` 和 `aria-hidden="true"`，颜色和大小跟随父元素。
- 由 `src/icons/Icon.tsx` 通过 `import.meta.glob(..., { query: "?raw" })` 内联进前端代码；目录里的每个 SVG 都会被打包，不用的图标请删除。NOTICE.md 已登记。
- 新增图标：从同一版本的包里复制 `outlined/<名字>.svg`，按上面方式处理。
