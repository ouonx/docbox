"""转换引擎检测回归测试：在 HKCU 临时登记假的 COM 程序（32 位视图、被 WPS 占用、路径失效等），验证 _probe_com_engine，结束后删除。用法：python tools/test-engine-detect.py"""
import json, shutil, sys, tempfile, winreg
from pathlib import Path

sys.path.insert(0, sys.argv[1] if len(sys.argv) > 1 else str(Path(__file__).resolve().parents[1] / "src-tauri" / "scripts"))
import office_engines as oe

tmp = Path(tempfile.mkdtemp(prefix="docbox-probe-"))
fake_word = tmp / "office" / "WINWORD.EXE"; fake_word.parent.mkdir()
fake_wps = tmp / "kingsoft" / "wps.exe"; fake_wps.parent.mkdir()
shutil.copyfile(r"C:\Windows\System32\notepad.exe", fake_word)
shutil.copyfile(r"C:\Windows\System32\notepad.exe", fake_wps)

V64, V32 = winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY
created = []

def put(path, value, view):
    key = winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, "Software\\Classes\\" + path, 0, winreg.KEY_ALL_ACCESS | view)
    winreg.SetValueEx(key, None, 0, winreg.REG_SZ, value)
    key.Close(); created.append((path, view))

def case(n, prog, clsid, server, view):
    put(f"{prog}\\CLSID", clsid, V64)
    if server is not None:
        put(f"CLSID\\{clsid}\\LocalServer32", server, view)

case(1, "DocBoxT1.Application", "{D0CB0C01-0000-4000-8000-0000DEB0C0DE}", f'"{fake_word}" /Automation', V32)   # 32-bit only
case(2, "DocBoxT2.Application", "{D0CB0C02-0000-4000-8000-0000DEB0C0DE}", f'"{fake_wps}" /Automation', V64)    # hijacked by WPS
case(3, "DocBoxT3.Application", "{D0CB0C03-0000-4000-8000-0000DEB0C0DE}", r'"C:\nope\WINWORD.EXE" /Automation', V64)  # broken path
case(4, "DocBoxT4.Application", "{D0CB0C04-0000-4000-8000-0000DEB0C0DE}", f'{fake_word} /Automation', V64)      # 64-bit, unquoted
results = {}
try:
    results["1 32位登记"] = oe._probe_com_engine("DocBoxT1.Application", "WINWORD.EXE")
    results["2 WPS占用Word"] = oe._probe_com_engine("DocBoxT2.Application", "WINWORD.EXE")
    results["2b 同一登记当WPS看"] = oe._probe_com_engine("DocBoxT2.Application", "wps.exe")
    results["3 路径失效"] = oe._probe_com_engine("DocBoxT3.Application", "WINWORD.EXE")
    results["4 64位正常"] = oe._probe_com_engine("DocBoxT4.Application", "WINWORD.EXE")
    results["5 没装"] = oe._probe_com_engine("DocBoxT5.Application", "NOSUCHAPP.EXE")
    results["本机真实"] = {k: (v["available"], v.get("problem")) for k, v in oe.detect_engines().items()}
finally:
    import subprocess
    for prog in ["DocBoxT1", "DocBoxT2", "DocBoxT3", "DocBoxT4"]:
        subprocess.run(["reg", "delete", f"HKCU\\Software\\Classes\\{prog}.Application", "/f"], capture_output=True)
    for i in range(1, 5):
        clsid = f"{{D0CB0C0{i}-0000-4000-8000-0000DEB0C0DE}}"
        for base in ["HKCU\\Software\\Classes\\CLSID", "HKCU\\Software\\Classes\\WOW6432Node\\CLSID"]:
            subprocess.run(["reg", "delete", f"{base}\\{clsid}", "/f"], capture_output=True)
    shutil.rmtree(tmp, ignore_errors=True)
    left = subprocess.run(["reg", "query", "HKCU\\Software\\Classes", "/f", "DocBoxT", "/k"], capture_output=True, text=True).stdout
    results["清理后残留"] = "DocBoxT" in left

expect = {"1 32位登记": (True, None), "2 WPS占用Word": (False, "com-other"), "2b 同一登记当WPS看": (True, None),
          "3 路径失效": (False, "com-missing"), "4 64位正常": (True, None), "5 没装": (False, "not-installed")}
ok = True
for name, (avail, prob) in expect.items():
    r = results[name]; good = r["available"] == avail and r["problem"] == prob; ok &= good
    print("PASS" if good else "FAIL", name, json.dumps(r, ensure_ascii=False))
print("本机真实", results["本机真实"]); print("清理后残留", results["清理后残留"])
print("ALL PASS" if ok and not results["清理后残留"] else "SOMETHING FAILED")
