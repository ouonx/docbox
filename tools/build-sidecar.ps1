$ErrorActionPreference = "Stop"

# 构建内置转换器（PyInstaller --onedir）。
# v0.7 起由 --onefile 改为 --onedir：每次调用不再把整个运行时解压到临时目录，启动明显更快。
# 产物：src-tauri/sidecar/fnt-converter/（fnt-converter.exe + _internal/），由 tauri.conf.json 的 bundle.resources 打包。

$appRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $appRoot "src-tauri"
$pythonScript = Join-Path $tauriRoot "scripts\converter.py"
$buildRoot = Join-Path $tauriRoot "sidecar-build"
$sidecarRoot = Join-Path $tauriRoot "sidecar"
# DOCBOX_PYTHON 可指向独立构建环境的 python.exe。
$python = $env:DOCBOX_PYTHON
if (-not $python) {
    $python = (Get-Command python -ErrorAction SilentlyContinue).Source
}
if (-not $python -or -not (Test-Path -LiteralPath $python)) {
    throw "未找到 Python 3。请先安装 Python，或把 python.exe 加入 PATH。"
}

$excludedModules = @(
    "IPython",
    "matplotlib",
    "pandas",
    "pytest",
    "setuptools",
    "tkinter",
    "torch",
    "tensorflow",
    "paddle",
    "paddleocr",
    "scipy",
    "sympy",
    "jinja2",
    "pygments",
    "notebook",
    "PyQt5",
    "PyQt6",
    "PySide6",
    # v0.7 P0-2：PDF → Word 改为自研，确保 AGPL 的 PyMuPDF 及 pdf2docx 即使装在构建环境里也不会被打包
    "fitz",
    "pymupdf",
    "pdf2docx"
)
$excludeArgs = $excludedModules | ForEach-Object { "--exclude-module=$_" }

& $python -m PyInstaller --noconfirm --clean --onedir --optimize 2 --name fnt-converter --collect-data rapidocr $excludeArgs --distpath (Join-Path $buildRoot "dist") --workpath (Join-Path $buildRoot "work") --specpath $buildRoot $pythonScript
if ($LASTEXITCODE -ne 0) { throw "PyInstaller 构建失败" }

$sourceDir = Join-Path $buildRoot "dist\fnt-converter"

# 瘦身：删除运行时用不到的大文件。
$internal = Join-Path $sourceDir "_internal"
$prune = @(
    "cv2\opencv_videoio_ffmpeg*.dll"
)
foreach ($pattern in $prune) {
    Get-ChildItem -Path (Join-Path $internal $pattern) -ErrorAction SilentlyContinue | Remove-Item -Force
}

$targetDir = Join-Path $sidecarRoot "fnt-converter"
if (Test-Path -LiteralPath $targetDir) { Remove-Item -LiteralPath $targetDir -Recurse -Force }
New-Item -ItemType Directory -Path $sidecarRoot -Force | Out-Null
Copy-Item -LiteralPath $sourceDir -Destination $targetDir -Recurse -Force
& $python (Join-Path $PSScriptRoot "collect-licenses.py") $targetDir
if ($LASTEXITCODE -ne 0) { throw "收集第三方许可文本失败" }
& node (Join-Path $PSScriptRoot "collect-app-licenses.mjs") (Join-Path $targetDir "licenses")
if ($LASTEXITCODE -ne 0) { throw "收集 Rust / 前端组件许可文本失败" }

# 许可检查：打包结果中不得出现 PyMuPDF / pdf2docx（AGPL）
$forbidden = Get-ChildItem -LiteralPath $targetDir -Recurse | Where-Object { $_.Name -match '^(fitz|pymupdf|pdf2docx)' -or $_.Name -match 'mupdf' }
if ($forbidden) { throw ("打包结果中仍含 PyMuPDF/pdf2docx：" + (($forbidden | Select-Object -First 5 | ForEach-Object { $_.FullName }) -join "; ")) }

# 冒烟：确认转换器可以启动
$exe = Join-Path $targetDir "fnt-converter.exe"
$status = & $exe engine-status
if ($LASTEXITCODE -ne 0) { throw "转换器冒烟测试失败" }
Write-Output $status
$bytes = (Get-ChildItem -LiteralPath $targetDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Output ("{0}  ({1:N0} 字节)" -f $targetDir, $bytes)
