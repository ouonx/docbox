# 版权与第三方组件声明

DocBox（纸间文档盒）版权归 © 2026 FNT 及各贡献者所有，按 GNU GPL 第 3 版（GPL-3.0-only）发布，全文见 [LICENSE](LICENSE)。名称和标志的使用规则见 [TRADEMARKS.md](TRADEMARKS.md)。

下列第三方组件的版权归各自权利人所有，分别适用自己的许可证。本文件只做概述，以组件自带的许可文本为准。

安装目录的 `fnt-converter/licenses/` 附有许可文本，构建时自动收集：

- 各 Python 包的文件夹、`Python-LICENSE.txt` 和 `README.txt` 清单
- `rust-crates.txt`：编译进主程序的 Rust 组件
- `npm-packages.txt`：界面使用的前端组件

## 转换器（Python，随安装包分发）

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| Python | 运行环境 | PSF-2.0 |
| PyInstaller 启动器 | 打包转换器 | GPL-2.0-or-later，附允许分发打包结果的例外条款 |
| pypdfium2 / PDFium | PDF 渲染 | BSD-3-Clause、Apache-2.0 及所带依赖的许可 |
| pikepdf / qpdf | PDF 压缩、编辑和标注 | MPL-2.0 / Apache-2.0 |
| pypdf | PDF 读写、合并 | BSD-3-Clause |
| ReportLab | 隐藏文字层、水印 | BSD-3-Clause |
| pdfplumber / pdfminer.six | 提取文字、坐标和表格 | MIT |
| Pillow | 图片处理 | MIT-CMU |
| fontTools | 生成字体子集 | MIT |
| python-docx、python-pptx、openpyxl、XlsxWriter、et_xmlfile | 读写 Office 文件 | MIT；XlsxWriter 为 BSD-2-Clause |
| lxml / libxml2 / libxslt | XML 处理 | BSD-3-Clause / MIT |
| mammoth、cobble | DOCX 转 HTML | BSD-2-Clause |
| markdown-it-py、mdurl | Markdown 转 HTML | MIT |
| pywin32 | 调用 Microsoft Office、WPS | PSF-2.0 |
| cryptography / OpenSSL | PDF 加密和解密 | Apache-2.0 或 BSD-3-Clause / Apache-2.0 |

## OCR（随安装包分发）

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| RapidOCR | OCR 流程 | Apache-2.0 |
| PP-OCR 模型（PaddleOCR） | 中英文检测、识别和方向判断 | Apache-2.0 |
| ONNX Runtime | 运行模型 | MIT |
| OpenCV（headless） | 图像处理；已去掉 FFmpeg 插件 | Apache-2.0 |
| NumPy | 数值计算 | BSD-3-Clause 等 |
| Shapely | 几何计算 | BSD-3-Clause |
| **GEOS** | Shapely 使用的几何库，以独立 DLL 分发 | **LGPL-2.1** |
| pyclipper | 多边形处理 | MIT |
| OmegaConf、ANTLR4 运行时、PyYAML | 读取配置 | BSD-3-Clause、BSD-3-Clause、MIT |
| certifi、tqdm | RapidOCR 的依赖 | MPL-2.0；MPL-2.0 与 MIT |

GEOS 的源代码见 <https://github.com/libgeos/geos>。你可以用接口兼容的版本替换 `fnt-converter/_internal/Shapely.libs/` 里的 DLL。

## 桌面外壳与界面

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| Tauri、wry、tao 及官方插件 | 桌面外壳 | Apache-2.0 或 MIT |
| webview2-com、windows、winreg | WebView2 打印、窗口和注册表 | MIT；windows 为 MIT 或 Apache-2.0 |
| cssparser、selectors、dtoa-short、option-ext 等 | Tauri 的间接依赖 | MPL-2.0 |
| React、React DOM | 界面 | MIT |
| PDF.js | 阅读器 | Apache-2.0 |
| PDF.js 附带的 CMap、标准字体 | 显示未内嵌的字体 | BSD-3-Clause（Adobe、Foxit）；SIL OFL-1.1（Liberation） |
| PDF.js 附带的 wasm 解码器 | JPEG 2000、JBIG2、色彩管理 | BSD-2-Clause、BSD-3-Clause、MIT、Apache-2.0 |

PDF.js 的许可文本在前端资源的 `pdfjs/` 目录里。

## 字体与图标

| 组件 | 用途 | 许可 | 许可文本 |
| --- | --- | --- | --- |
| IBM Plex Sans | 英文和数字 | SIL OFL-1.1 | `public/fonts/plex/LICENSE-IBM-Plex.txt` |
| 字写圆黑 ZiXie Round Hei（衍生自思源黑体） | 中文 | SIL OFL-1.1 | `public/fonts/zixie/OFL.txt` |
| Material Symbols Outlined | 界面图标 | Apache-2.0 | `src/icons/LICENSE-material-symbols.txt` |

## 不随 DocBox 分发

Microsoft Office、WPS Office、LibreOffice、Microsoft Edge WebView2 和 Windows 系统字体。DocBox 只调用你电脑上已安装的版本，它们的许可归各自权利人所有。编辑 PDF 时，DocBox 会把用到的系统字体字形嵌入输出文件，请自行确认字体许可允许这样使用。
