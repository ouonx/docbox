//! v0.7 P1：“设为默认 PDF 打开程序”（默认关闭）。
//!
//! 只写当前用户（HKCU）下的注册项，不需要管理员权限：
//! - `Software\Classes\DocBox.PDF`：ProgID，打开命令为 `"<DocBox.exe>" "%1"`；
//! - `Software\Classes\.pdf\OpenWithProgids` 中的 `DocBox.PDF` 值：出现在“打开方式”列表；
//! - `Software\FNT\DocBox\Capabilities` 与 `Software\RegisteredApplications\DocBox`：出现在 Windows“默认应用”设置中。
//!
//! Windows 10/11 不允许程序直接修改默认程序（UserChoice 受系统校验保护），本模块从不写 UserChoice；
//! 开启后打开系统“默认应用”页面，由用户自己选择 DocBox。关闭时删除上述全部注册项。

use serde::Serialize;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

const PROG_ID: &str = "DocBox.PDF";
const APP_NAME: &str = "DocBox";
const CAPABILITIES: &str = r"Software\FNT\DocBox\Capabilities";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssociationStatus {
    /// 已在 HKCU 注册 DocBox 为可选的 PDF 打开程序
    registered: bool,
    /// 注册的命令指向的不是当前程序（例如移动了安装位置）
    stale: bool,
    /// 当前用户在 Windows 中选定的默认 PDF 程序就是 DocBox（只读 UserChoice，不修改）
    is_default: bool,
    /// UserChoice 中记录的 ProgId，便于界面说明当前默认程序
    current_prog_id: Option<String>,
}

fn open_command() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|error| format!("无法定位程序路径：{error}"))?;
    Ok(format!("\"{}\" \"%1\"", exe.display()))
}

fn hkcu() -> RegKey { RegKey::predef(HKEY_CURRENT_USER) }

pub fn status() -> AssociationStatus {
    let root = hkcu();
    let command: Option<String> = root.open_subkey(format!(r"Software\Classes\{PROG_ID}\shell\open\command")).ok().and_then(|key| key.get_value("").ok());
    let listed = root.open_subkey(r"Software\Classes\.pdf\OpenWithProgids").ok().map(|key| key.get_raw_value(PROG_ID).is_ok()).unwrap_or(false);
    let registered = command.is_some() && listed;
    let stale = match (&command, open_command()) { (Some(value), Ok(expected)) => !value.eq_ignore_ascii_case(&expected), _ => false };
    let current_prog_id: Option<String> = root.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.pdf\UserChoice").ok().and_then(|key| key.get_value("ProgId").ok());
    AssociationStatus { registered, stale, is_default: current_prog_id.as_deref() == Some(PROG_ID), current_prog_id }
}

pub fn register() -> Result<(), String> {
    let root = hkcu();
    let command = open_command()?;
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let map = |error: std::io::Error| format!("写入注册表失败：{error}");
    let (prog, _) = root.create_subkey(format!(r"Software\Classes\{PROG_ID}")).map_err(map)?;
    prog.set_value("", &"PDF 文档（DocBox）").map_err(map)?;
    prog.set_value("FriendlyTypeName", &"PDF 文档").map_err(map)?;
    let (icon, _) = prog.create_subkey("DefaultIcon").map_err(map)?;
    icon.set_value("", &format!("\"{}\",0", exe.display())).map_err(map)?;
    let (open, _) = prog.create_subkey(r"shell\open").map_err(map)?;
    open.set_value("FriendlyAppName", &"DocBox 纸间文档盒").map_err(map)?;
    let (cmd, _) = open.create_subkey("command").map_err(map)?;
    cmd.set_value("", &command).map_err(map)?;
    let (with, _) = root.create_subkey(r"Software\Classes\.pdf\OpenWithProgids").map_err(map)?;
    with.set_value(PROG_ID, &"").map_err(map)?;
    let (caps, _) = root.create_subkey(CAPABILITIES).map_err(map)?;
    caps.set_value("ApplicationName", &"DocBox 纸间文档盒").map_err(map)?;
    caps.set_value("ApplicationDescription", &"本地 PDF 阅读、转换与整理").map_err(map)?;
    let (assoc, _) = caps.create_subkey("FileAssociations").map_err(map)?;
    assoc.set_value(".pdf", &PROG_ID).map_err(map)?;
    let (apps, _) = root.create_subkey(r"Software\RegisteredApplications").map_err(map)?;
    apps.set_value(APP_NAME, &CAPABILITIES).map_err(map)?;
    Ok(())
}

/// 删除注册项：只删 DocBox 自己的 ProgID、能力键和登记值；`.pdf\OpenWithProgids`、`Software\FNT` 等父键
/// 可能原本就存在（例如安装程序写入的键），一律保留，保证注册表回到开启前的状态。
pub fn unregister() -> Result<(), String> {
    let root = hkcu();
    let map = |error: std::io::Error| format!("删除注册表项失败：{error}");
    let ignore_missing = |result: std::io::Result<()>| match result { Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(map(error)), _ => Ok(()) };
    ignore_missing(root.delete_subkey_all(format!(r"Software\Classes\{PROG_ID}")))?;
    if let Ok(with) = root.open_subkey_with_flags(r"Software\Classes\.pdf\OpenWithProgids", KEY_READ | KEY_WRITE) {
        ignore_missing(with.delete_value(PROG_ID))?;
    }
    if let Ok(apps) = root.open_subkey_with_flags(r"Software\RegisteredApplications", KEY_READ | KEY_WRITE) {
        ignore_missing(apps.delete_value(APP_NAME))?;
    }
    ignore_missing(root.delete_subkey_all(r"Software\FNT\DocBox"))?;
    Ok(())
}

/// 打开 Windows“默认应用”中 DocBox 的设置页（由用户自己选择是否设为默认）。
pub fn open_default_apps_settings() -> Result<(), String> {
    // 用 ShellExecute 打开 ms-settings 协议（explorer.exe 带查询参数时会误开“文档”文件夹）
    tauri_plugin_opener::open_url(format!("ms-settings:defaultapps?registeredAppUser={APP_NAME}"), None::<&str>)
        .map_err(|error| format!("无法打开 Windows 默认应用设置：{error}"))
}
