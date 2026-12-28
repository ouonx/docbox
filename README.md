# DocBox · 纸间文档盒

开源的 Windows 桌面 PDF 工具：阅读、标注、编辑、格式转换和离线 OCR。文件只在你的电脑上处理，不上传，不需要账号。

[官网与下载](https://docbox.fornowtoday.com) · [功能说明](docs/features.md) · [参与贡献](CONTRIBUTING.md)

*DocBox is an open-source, offline-first PDF toolkit for Windows: read, annotate, edit, convert and OCR (Chinese and English) without uploading files. The interface is in Simplified Chinese. Licensed under GPL-3.0.*

## 能做什么

- **阅读**：连续滚动、缩略图、书签、全文搜索、多标签页
- **标注与签名**：高亮、下划线、便签、手绘、印章、手写签名，保存为标准 PDF 注释
- **编辑**：改字、加字、移动或替换图片、清理文档信息
- **页面管理**：排序、旋转、删除、插入、合并、拆分
- **转换**：Word、Excel、PPT、图片、网页、Markdown、文本转 PDF；PDF 转 Word、Excel、PPT、图片、文本、Markdown
- **OCR**：离线识别中文和英文，可输出文本、Markdown、Word 或可搜索 PDF
- **批量处理**：压缩、水印、页码、加密、解密

PDF 转 Word、转 Excel 和 OCR 都是近似还原，软件会在结果旁给出提示。已知的不足写在[功能说明](docs/features.md)里。

## 系统要求

- Windows 10 或 11，64 位。
- 界面使用 Microsoft WebView2，系统通常自带，缺少时安装器会补装。
- Word、Excel、PPT 转 PDF 会调用本机的 Microsoft Office、WPS 或 LibreOffice。都没有时，DOCX、XLSX 和 CSV 使用内置的简易排版，PPT 和 DOC、XLS 等旧格式不能转换。

## 从源码构建

需要：

- Node.js 22 或更高版本
- Rust stable（MSVC 工具链）和 Visual Studio C++ 生成工具
- 64 位 Python 3.13

在 PowerShell 里依次运行：

```powershell
npm ci

# 内置转换器：建独立的 Python 环境，再打包
py -3.13 -m venv .venv
.venv\Scripts\python.exe -m pip install --no-deps -r tools\requirements-sidecar.txt
$env:DOCBOX_PYTHON = "$PWD\.venv\Scripts\python.exe"
powershell -ExecutionPolicy Bypass -File tools\build-sidecar.ps1

# 开发运行
npm run tauri dev

# 生成安装包
npm run tauri build
```

`--no-deps` 不能省，否则会装进第二份 OpenCV。安装包在 `src-tauri\target\release\bundle\nsis\`。

## 测试

```powershell
.venv\Scripts\python.exe tools\make-test-samples.py
.venv\Scripts\python.exe tools\test-pdf-edit.py
.venv\Scripts\python.exe tools\test-ocr-lines.py
.venv\Scripts\python.exe tools\test-engine-detect.py
npx tsc --noEmit
```

样本由脚本生成，不含真实文档。`test-engine-detect.py` 会在当前用户的注册表里临时写入几个测试项，结束时删除。

## 代码结构

| 位置 | 内容 |
| --- | --- |
| `src/` | 界面（React + TypeScript） |
| `src-tauri/src/` | 桌面外壳（Rust + Tauri 2） |
| `src-tauri/scripts/` | 转换器：格式转换、OCR、编辑和标注（Python） |
| `tools/` | 构建、许可收集和测试脚本 |

## 许可证

代码按 [GNU GPL 第 3 版](LICENSE)（GPL-3.0-only）发布。个人和单位都可以免费使用，包括商业用途。发布原版或修改版时，要沿用同一许可证并提供源代码。

“DocBox”“纸间文档盒”名称和盒子标志不随代码授权，见 [TRADEMARKS.md](TRADEMARKS.md)。第三方组件见 [NOTICE.md](NOTICE.md)。

0.7.6 及更早的安装包按当时附带的许可发布，GPL-3.0 从 0.7.7 开始适用。

## 联系

使用问题和建议请提 [issue](https://github.com/ouonx/docbox/issues)，也可以发邮件到 [ouo@fornowtoday.com](mailto:ouo@fornowtoday.com)。
