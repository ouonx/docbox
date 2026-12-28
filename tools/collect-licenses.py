"""把内置转换器使用的第三方 Python 包许可文本复制到 <目标目录>/licenses/<包名>/。

用法：python tools/collect-licenses.py <sidecar 目录>
由 tools/build-sidecar.ps1 调用。包名取自 tools/requirements-sidecar.txt，间接依赖也会收进来。
"""
import importlib.metadata as metadata
import re
import sys
from pathlib import Path

REQUIREMENTS = Path(__file__).with_name("requirements-sidecar.txt")
# 只在构建时使用、不进入成品的包。PyInstaller 的启动器会进入成品，所以保留。
BUILD_ONLY = {"altgraph", "packaging", "pefile", "pyinstaller-hooks-contrib", "pywin32-ctypes", "setuptools"}
LICENSE_NAME = re.compile(r"(LICEN[CS]E|COPYING|NOTICE|AUTHORS)", re.IGNORECASE)


def package_names() -> list[str]:
    lines = REQUIREMENTS.read_text(encoding="utf-8").splitlines()
    names = [match.group(1) for line in lines if (match := re.match(r"([A-Za-z0-9._-]+)==", line.strip()))]
    return [name for name in names if name.lower() not in BUILD_ONLY]


def license_label(meta) -> str:
    text = (meta.get("License-Expression") or meta.get("License") or "").strip()
    if text:
        return text.splitlines()[0][:80]
    classifiers = [item.split("::")[-1].strip() for item in meta.get_all("Classifier") or [] if item.startswith("License")]
    return "; ".join(classifiers) or "见许可文件"


def main() -> None:
    target = Path(sys.argv[1]) / "licenses"
    target.mkdir(parents=True, exist_ok=True)
    summary, missing = [], []
    for name in package_names():
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            missing.append(name)
            continue
        label = license_label(dist.metadata)
        folder = target / f"{dist.metadata['Name']}-{dist.version}"
        folder.mkdir(exist_ok=True)
        copied = 0
        for file in dist.files or []:
            parts = Path(str(file)).parts
            if ".dist-info" in str(file) and any(LICENSE_NAME.search(part) for part in parts[1:]) or LICENSE_NAME.search(parts[-1]):
                source = Path(dist.locate_file(file))
                if source.is_file() and source.suffix not in {".py", ".pyc", ".pyd", ".dll"}:
                    (folder / "_".join(parts[1:]) if len(parts) > 1 else folder / parts[-1]).write_bytes(source.read_bytes())
                    copied += 1
        if copied == 0:
            homepage = dist.metadata.get("Home-page") or dist.metadata.get("Project-URL") or ""
            info = f"{dist.metadata['Name']} {dist.version}\n许可：{label}\n项目主页：{homepage}\n"
            (folder / "LICENSE-INFO.txt").write_text(info, encoding="utf-8")
        summary.append(f"{dist.metadata['Name']} {dist.version}\t{label}\t{copied} 个许可文件")
    if missing:
        raise SystemExit("构建环境缺少这些包，无法收集许可：" + "、".join(missing))
    python_license = Path(sys.base_prefix) / "LICENSE.txt"
    if not python_license.is_file():
        raise SystemExit(f"找不到 Python 许可文件：{python_license}")
    (target / "Python-LICENSE.txt").write_bytes(python_license.read_bytes())
    summary.append(f"Python {sys.version.split()[0]}\tPSF-2.0\t见 Python-LICENSE.txt")
    (target / "README.txt").write_text("DocBox 内置转换器所用第三方组件及许可\n\n" + "\n".join(summary) + "\n", encoding="utf-8")
    print("\n".join(summary))


if __name__ == "__main__":
    main()
