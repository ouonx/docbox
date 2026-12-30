// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use tauri::Manager;
use tauri_plugin_shell::ShellExt;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

#[cfg(windows)]
mod webview_print;
#[cfg(windows)]
mod file_assoc;
#[cfg(windows)]
mod window_chrome;

/// 通过文件关联/命令行参数启动时要打开的 PDF（前端启动后取走一次）。
#[derive(Default)]
struct LaunchFile(Mutex<Option<String>>);

/// 引擎检测结果缓存（设置页“重新检测”时刷新）。
#[derive(Default)]
struct EngineCache(Mutex<Option<serde_json::Value>>);

const SUPPORTED_EXTENSIONS: &[&str] = &["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "txt", "md", "markdown", "html", "htm", "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "mp3", "wav", "m4a", "ogg", "mp4", "webm", "mov", "mkv"];

#[derive(Serialize)]
struct LocalFile {
    path: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuildIdentity {
    product: &'static str,
    owner: &'static str,
    website: &'static str,
    contact: &'static str,
    version: &'static str,
    build_id: &'static str,
    license: &'static str,
}

#[tauri::command]
fn build_identity() -> BuildIdentity {
    BuildIdentity {
        product: "DocBox 纸间文档盒",
        owner: "青山又",
        website: "https://docbox.fornowtoday.com",
        contact: "ou@makotou.com",
        version: env!("CARGO_PKG_VERSION"),
        build_id: "DOCBOX-CN-2026-04",
        license: "GPL-3.0-only",
    }
}

#[tauri::command]
fn configure_resource_paths(cache: tauri::State<'_, EngineCache>, libreoffice_path: Option<String>, temp_directory: Option<String>, engine_preferences: Option<std::collections::HashMap<String, String>>) -> Result<(), String> {
    match libreoffice_path.filter(|value| !value.trim().is_empty()) {
        Some(value) => {
            let path = PathBuf::from(&value);
            if !path.is_file() || !path.file_name().and_then(|name| name.to_str()).map(|name| name.eq_ignore_ascii_case("soffice.exe")).unwrap_or(false) {
                return Err("请选择 LibreOffice program 文件夹中的 soffice.exe".into());
            }
            std::env::set_var("FNT_LIBREOFFICE_PATH", path);
        }
        None => std::env::remove_var("FNT_LIBREOFFICE_PATH"),
    }
    match temp_directory.filter(|value| !value.trim().is_empty()) {
        Some(value) => {
            let path = PathBuf::from(&value);
            if !path.is_dir() { return Err("选择的临时文件夹不存在".into()); }
            std::env::set_var("FNT_TEMP_PATH", path);
        }
        None => std::env::remove_var("FNT_TEMP_PATH"),
    }
    // 手动指定引擎：documents / spreadsheets / presentations → auto | office | wps | libreoffice | builtin
    let preferences = engine_preferences.unwrap_or_default();
    for category in ["documents", "spreadsheets", "presentations"] {
        let value = preferences.get(category).map(|value| value.as_str()).unwrap_or("auto");
        if !["auto", "office", "wps", "libreoffice", "builtin"].contains(&value) { return Err(format!("未知引擎选项：{value}")); }
        std::env::set_var(format!("FNT_ENGINE_{}", category.to_ascii_uppercase()), value);
    }
    *cache.0.lock().map_err(|_| "引擎缓存不可用")? = None;
    Ok(())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(path);
    if !target.exists() { return Err("结果文件不存在，可能已被移动或删除".into()); }
    Command::new("explorer.exe")
        .arg(format!("/select,{}", target.to_string_lossy()))
        .spawn()
        .map_err(|error| format!("无法打开结果位置：{error}"))?;
    Ok(())
}

/// 用系统默认程序打开转换结果。只认 DocBox 会生成的文件类型和文件夹，不会运行程序。
#[tauri::command]
fn open_result(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = PathBuf::from(&path);
    if !target.exists() { return Err("文件不存在，可能已被移动或删除".into()); }
    let known = target.extension().and_then(|value| value.to_str()).map(|value| value.to_ascii_lowercase())
        .is_some_and(|value| ["pdf", "docx", "xlsx", "pptx", "txt", "md", "png", "jpg", "zip"].contains(&value.as_str()));
    if !target.is_dir() && !known { return Err("这种文件请到所在文件夹里打开".into()); }
    app.opener().open_path(path, None::<&str>).map_err(|error| format!("打不开这个文件：{error}"))
}

fn collect_supported_files(directory: &Path, files: &mut Vec<LocalFile>) -> Result<(), String> {
    for entry in fs::read_dir(directory).map_err(|error| format!("无法读取文件夹：{error}"))? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        if path.is_dir() {
            collect_supported_files(&path, files)?;
        } else if path.extension().and_then(|value| value.to_str()).map(|value| SUPPORTED_EXTENSIONS.contains(&value.to_ascii_lowercase().as_str())).unwrap_or(false) {
            let size = entry.metadata().map_err(|error| error.to_string())?.len();
            files.push(LocalFile { path: path.to_string_lossy().to_string(), size });
        }
    }
    Ok(())
}

#[tauri::command]
fn list_supported_files(directory: String) -> Result<Vec<LocalFile>, String> {
    let path = PathBuf::from(directory);
    if !path.is_dir() { return Err("选择的路径不是文件夹".into()); }
    let mut files = Vec::new();
    collect_supported_files(&path, &mut files)?;
    files.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));
    Ok(files)
}

#[tauri::command]
fn expand_dropped_paths(paths: Vec<String>) -> Result<Vec<LocalFile>, String> {
    let mut files = Vec::new();
    for value in paths {
        let path = PathBuf::from(value);
        if path.is_dir() {
            collect_supported_files(&path, &mut files)?;
        } else if path.is_file() && path.extension().and_then(|extension| extension.to_str()).map(|extension| SUPPORTED_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())).unwrap_or(false) {
            files.push(LocalFile { path: path.to_string_lossy().to_string(), size: path.metadata().map_err(|error| error.to_string())?.len() });
        }
    }
    files.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));
    Ok(files)
}

#[tauri::command]
fn validate_batch_inputs(sources: Vec<String>) -> Result<u64, String> {
    let mut total = 0_u64;
    for source in sources {
        let metadata = fs::metadata(&source).map_err(|error| format!("无法读取 {source}：{error}"))?;
        total = total.checked_add(metadata.len()).ok_or("批量大小计算溢出")?;
        if total > 2 * 1024 * 1024 * 1024 { return Err("一次批量任务的总输入不能超过 2GB".into()); }
    }
    Ok(total)
}

#[tauri::command]
fn resolve_output_path(directory: String, file_name: String, conflict: String) -> Result<String, String> {
    let directory = PathBuf::from(directory);
    if !directory.is_dir() { return Err("输出文件夹不存在".into()); }
    let sanitized: String = file_name.chars().map(|character| if "<>:\"/\\|?*".contains(character) { '_' } else { character }).collect();
    let requested = directory.join(sanitized);
    if !requested.exists() || conflict == "overwrite" { return Ok(requested.to_string_lossy().to_string()); }
    if conflict == "skip" { return Err("SKIP_EXISTS".into()); }
    let stem = requested.file_stem().and_then(|value| value.to_str()).unwrap_or("output");
    let extension = requested.extension().and_then(|value| value.to_str()).unwrap_or("");
    for index in 1..10_000 {
        let candidate_name = if extension.is_empty() { format!("{stem} ({index})") } else { format!("{stem} ({index}).{extension}") };
        let candidate = directory.join(candidate_name);
        if !candidate.exists() { return Ok(candidate.to_string_lossy().to_string()); }
    }
    Err("无法生成不冲突的输出文件名".into())
}

#[tauri::command]
fn read_preview_text(path: String) -> Result<String, String> {
    let path = PathBuf::from(path);
    let allowed = ["txt", "md", "markdown", "csv", "html", "htm", "json", "log"];
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    if !allowed.contains(&extension.as_str()) { return Err("该格式不支持文本预览".into()); }
    let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
    if metadata.len() > 5 * 1024 * 1024 { return Err("文本超过 5MB，请使用外部编辑器打开".into()); }
    let bytes = fs::read(path).map_err(|error| format!("无法读取文本：{error}"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
async fn merge_images_to_pdf(app: tauri::AppHandle, sources: Vec<String>, destination: String) -> Result<String, String> {
    if sources.is_empty() { return Err("至少选择一张图片".into()); }
    let mut args = vec!["images-to-pdf".to_string(), "--destination".to_string(), destination.clone()];
    for source in sources { args.push("--source".to_string()); args.push(source); }
    let output = converter_command(&app)?
        .args(args).output().await.map_err(|error| error.to_string())?;
    if output.status.success() { Ok(destination) } else { Err(String::from_utf8_lossy(&output.stderr).trim().to_string()) }
}

#[tauri::command]
async fn images_to_scan_pdf(app: tauri::AppHandle, sources: Vec<String>, destination: String) -> Result<serde_json::Value, String> {
    if sources.is_empty() { return Err("至少选择一张图片".into()); }
    let mut args = vec!["images-to-scan-pdf".to_string(), "--destination".to_string(), destination.clone()];
    for source in sources { args.push("--source".to_string()); args.push(source); }
    run_converter(&app, args, destination, None).await
}

/// 内置转换器（PyInstaller --onedir）随安装包作为资源分发在 `<资源目录>/fnt-converter/`。
/// 仅调试构建可用环境变量 FNT_CONVERTER_PATH 指向其他 fnt-converter.exe（发布版忽略）。
fn converter_command(app: &tauri::AppHandle) -> Result<tauri_plugin_shell::process::Command, String> {
    let bundled = || -> Result<PathBuf, String> {
        Ok(app.path().resource_dir().map_err(|error| format!("无法定位资源目录：{error}"))?.join("fnt-converter").join("fnt-converter.exe"))
    };
    #[cfg(debug_assertions)]
    let path = match std::env::var_os("FNT_CONVERTER_PATH") { Some(value) => PathBuf::from(value), None => bundled()? };
    #[cfg(not(debug_assertions))]
    let path = bundled()?;
    if !path.is_file() { return Err(format!("未找到内置转换器：{}。请重新安装 DocBox。", path.display())); }
    Ok(app.shell().command(path))
}

/// 运行转换器并返回 `{ destination, notices, ... }`：转换器最后一行 JSON 中的字段（如质量提示 notices）原样带回前端。
async fn run_converter(app: &tauri::AppHandle, args: Vec<String>, destination: String, job: Option<&JobCtx>) -> Result<serde_json::Value, String> {
    let output = converter_output(app, args, job).await?;
    let mut report = last_json_line(&output);
    report["destination"] = serde_json::Value::String(destination);
    if report.get("notices").is_none() { report["notices"] = serde_json::json!([]); }
    Ok(report)
}

fn last_json_line(output: &str) -> serde_json::Value {
    output.lines().rev().find(|line| line.trim_start().starts_with('{'))
        .and_then(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|value| value.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// 运行转换器，返回 stdout（不含进度行）。带任务上下文时：传入取消标记文件与 DOCBOX_PROGRESS=1，
/// 把转换器输出的 `@@progress {...}` 行转成 `convert-progress` 事件；被取消时返回 Err("CANCELLED")。
async fn converter_output(app: &tauri::AppHandle, args: Vec<String>, job: Option<&JobCtx>) -> Result<String, String> {
    use tauri_plugin_shell::process::CommandEvent;
    let mut command = converter_command(app)?.args(args);
    if let Some(ctx) = job {
        let cancel_file = {
            let jobs = app.state::<ConvertJobs>();
            let map = jobs.0.lock().map_err(|_| "任务列表不可用")?;
            let entry = map.get(&ctx.id).ok_or("任务未登记")?;
            if entry.cancelled { return Err(CANCELLED.into()); }
            entry.cancel_file.clone()
        };
        command = command.env("DOCBOX_CANCEL_FILE", cancel_file).env("DOCBOX_PROGRESS", "1");
    }
    let (mut rx, child) = command.spawn().map_err(|error| error.to_string())?;
    if let Some(ctx) = job { ctx.set_pid(app, Some(child.pid())); }
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = None;
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                let line = line.trim_end_matches(['\r', '\n']);
                if let Some(rest) = line.strip_prefix("@@progress ") {
                    if let (Some(ctx), Ok(value)) = (job, serde_json::from_str::<serde_json::Value>(rest)) { ctx.emit(app, value); }
                } else {
                    stdout.push_str(line);
                    stdout.push('\n');
                }
            }
            CommandEvent::Stderr(bytes) => {
                stderr.push_str(String::from_utf8_lossy(&bytes).trim_end_matches(['\r', '\n']));
                stderr.push('\n');
            }
            CommandEvent::Terminated(payload) => code = payload.code,
            _ => {}
        }
    }
    drop(child);
    if let Some(ctx) = job {
        ctx.set_pid(app, None);
        if ctx.is_cancelled(app) || code == Some(3) { return Err(CANCELLED.into()); }
    }
    if code == Some(0) { Ok(stdout.trim().to_string()) } else { Err(stderr.trim().to_string()) }
}

// ---------------------------------------------------------------------------
// 任务进度与取消
//
// 前端调用转换命令时可带 `jobId`（字符串）。运行期间后端发出 Tauri 事件 `convert-progress`，载荷：
//   { jobId: string,            // 调用时传入的 jobId
//     stage: string,            // 阶段代码：office-start | office-convert | ocr-load | page | writing | print | merge | file
//     label: string,            // 直接显示的中文阶段文字，如“正在启动 Word…”“正在识别 3/200 页”
//     hint?: string,            // 补充说明（如“Word 首次启动可能需要 15–50 秒，请稍候”）
//     page?: number, total?: number,   // 页进度（1 起）；多文件转 PDF 时为当前文件内的页
//     percent?: number,         // 0–100，整个任务的进度；没有时界面保持原来的估算进度
//     fileIndex?: number, fileCount?: number }  // 多文件转 PDF：当前第几个文件（1 起）
// 前端类型与订阅见 src/components/convertProgress.ts。
// 取消：调用 `cancel_conversion({ jobId })`。转换器在当前页结束后停止、删除不完整输出并退出；
// 20 秒内仍未退出时结束整个转换器进程树。被取消的命令返回错误字符串 "CANCELLED"。
// ---------------------------------------------------------------------------
const CANCELLED: &str = "CANCELLED";

#[derive(Default)]
struct ConvertJobs(Mutex<std::collections::HashMap<String, RunningJob>>);

struct RunningJob {
    cancel_file: PathBuf,
    pid: Option<u32>,
    cancelled: bool,
}

/// 一次转换调用的进度上下文：多文件时把单个文件的进度映射到整体（base + percent × span）。
struct JobCtx {
    id: String,
    file_index: Option<usize>,
    file_count: Option<usize>,
    base: f64,
    span: f64,
}

impl JobCtx {
    fn new(id: &str) -> Self { JobCtx { id: id.to_string(), file_index: None, file_count: None, base: 0.0, span: 1.0 } }

    /// 多文件：第 index 个（0 起）文件占整体的 1/count，最后留 5% 给合并。
    fn for_file(id: &str, index: usize, count: usize) -> Self {
        let share = 95.0 / count as f64;
        JobCtx { id: id.to_string(), file_index: Some(index + 1), file_count: Some(count), base: index as f64 * share, span: share / 100.0 }
    }

    fn emit(&self, app: &tauri::AppHandle, mut value: serde_json::Value) {
        use tauri::Emitter;
        if !value.is_object() { return; }
        value["jobId"] = serde_json::Value::String(self.id.clone());
        if let Some(percent) = value.get("percent").and_then(|value| value.as_f64()) {
            value["percent"] = serde_json::json!(((self.base + percent * self.span) * 10.0).round() / 10.0);
        }
        if let (Some(index), Some(count)) = (self.file_index, self.file_count) {
            value["fileIndex"] = serde_json::json!(index);
            value["fileCount"] = serde_json::json!(count);
        }
        let _ = app.emit("convert-progress", value);
    }

    fn stage(&self, app: &tauri::AppHandle, stage: &str, label: &str, percent: Option<f64>) {
        let mut value = serde_json::json!({ "stage": stage, "label": label });
        if let Some(percent) = percent { value["percent"] = serde_json::json!(percent); }
        self.emit(app, value);
    }

    fn set_pid(&self, app: &tauri::AppHandle, pid: Option<u32>) {
        if let Ok(mut map) = app.state::<ConvertJobs>().0.lock() {
            if let Some(entry) = map.get_mut(&self.id) { entry.pid = pid; }
        }
    }

    fn is_cancelled(&self, app: &tauri::AppHandle) -> bool {
        app.state::<ConvertJobs>().0.lock().ok().and_then(|map| map.get(&self.id).map(|entry| entry.cancelled)).unwrap_or(false)
    }
}

/// 登记任务；返回的守卫在任务结束（drop）时注销并删除取消标记文件。
struct JobGuard { app: tauri::AppHandle, id: String, cancel_file: PathBuf }

impl Drop for JobGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.app.state::<ConvertJobs>().0.lock() { map.remove(&self.id); }
        let _ = fs::remove_file(&self.cancel_file);
    }
}

fn begin_job(app: &tauri::AppHandle, id: &str) -> Result<JobGuard, String> {
    let safe: String = id.chars().filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-').take(48).collect();
    let cancel_file = std::env::temp_dir().join(format!("docbox-cancel-{}-{safe}", std::process::id()));
    let _ = fs::remove_file(&cancel_file);
    let jobs = app.state::<ConvertJobs>();
    let mut map = jobs.0.lock().map_err(|_| "任务列表不可用")?;
    if map.contains_key(id) { return Err("同一任务已在运行".into()); }
    map.insert(id.to_string(), RunningJob { cancel_file: cancel_file.clone(), pid: None, cancelled: false });
    Ok(JobGuard { app: app.clone(), id: id.to_string(), cancel_file })
}

/// 取消后兜底清理：转换器被强制结束时可能留下本次新建的不完整输出（正常取消时转换器已自行删除）。
fn cleanup_cancelled<T>(result: Result<T, String>, destination: &Path, existed_before: bool) -> Result<T, String> {
    if result.is_err() {
        // 转换器先写同目录的临时文件再替换；被强制结束时临时文件会留下（v0.7.3）
        let _ = fs::remove_file(partial_path(destination));
    }
    if matches!(&result, Err(error) if error == CANCELLED) && !existed_before && destination.is_file() {
        let _ = fs::remove_file(destination);
    }
    result
}

/// 与 converter.py 的 partial_path 一致：`名称.docbox-partial.扩展名`，与目标同目录。
fn partial_path(destination: &Path) -> PathBuf {
    let stem = destination.file_stem().map(|value| value.to_string_lossy().to_string()).unwrap_or_default();
    let suffix = destination.extension().map(|value| format!(".{}", value.to_string_lossy())).unwrap_or_default();
    destination.with_file_name(format!("{stem}.docbox-partial{suffix}"))
}

/// 先写临时文件再替换，失败时不动原有的同名文件。
fn copy_atomically(from: &Path, to: &Path) -> Result<(), String> {
    let partial = partial_path(to);
    let outcome = fs::copy(from, &partial).map_err(|error| format!("无法写入结果：{error}"))
        .and_then(|_| fs::rename(&partial, to).map_err(|error| format!("无法写入 {}：文件可能正被其他程序打开（{error}）", to.display())));
    if outcome.is_err() { let _ = fs::remove_file(&partial); }
    outcome
}

/// 带 jobId 时登记任务、转发进度并支持取消；不带时与原来的 run_converter 相同。
async fn run_job(app: &tauri::AppHandle, args: Vec<String>, destination: String, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let Some(id) = job_id.filter(|value| !value.is_empty()) else { return run_converter(app, args, destination, None).await; };
    let target = PathBuf::from(&destination);
    let existed_before = target.exists();
    let _guard = begin_job(app, &id)?;
    let ctx = JobCtx::new(&id);
    let result = run_converter(app, args, destination, Some(&ctx)).await;
    cleanup_cancelled(result, &target, existed_before)
}

#[tauri::command]
fn cancel_conversion(app: tauri::AppHandle, job_id: String) -> Result<bool, String> {
    let (cancel_file, pid) = {
        let jobs = app.state::<ConvertJobs>();
        let mut map = jobs.0.lock().map_err(|_| "任务列表不可用")?;
        let Some(entry) = map.get_mut(&job_id) else { return Ok(false); };
        entry.cancelled = true;
        (entry.cancel_file.clone(), entry.pid)
    };
    fs::write(&cancel_file, b"1").map_err(|error| format!("无法发出取消请求：{error}"))?;
    if let Some(pid) = pid {
        // 兜底：20 秒内转换器仍未在页边界退出（如卡在单个超大页），结束整个转换器进程树
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(20));
            let still_running = app.state::<ConvertJobs>().0.lock().ok().and_then(|map| map.get(&job_id).map(|entry| entry.pid == Some(pid))).unwrap_or(false);
            if still_running { kill_process_tree(pid); }
        });
    }
    Ok(true)
}

fn kill_process_tree(pid: u32) {
    let mut command = Command::new("taskkill");
    command.args(["/F", "/T", "/PID", &pid.to_string()]);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x0800_0000); }
    let _ = command.output();
}

#[tauri::command]
async fn merge_pdfs(app: tauri::AppHandle, sources: Vec<String>, destination: String) -> Result<serde_json::Value, String> {
    let mut args = vec!["merge-pdf".into(), "--destination".into(), destination.clone()];
    for source in sources { args.push("--source".into()); args.push(source); }
    run_converter(&app, args, destination, None).await
}

#[tauri::command]
async fn split_pdf(app: tauri::AppHandle, source: String, destination: String, every: u32, password: Option<String>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["split-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--every".into(), every.to_string()];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn encrypt_pdf(app: tauri::AppHandle, source: String, destination: String, password: String, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let args = vec!["encrypt-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), format!("--password={password}")];
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn decrypt_pdf(app: tauri::AppHandle, source: String, destination: String, password: String, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let args = vec!["decrypt-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), format!("--password={password}")];
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn organize_pdf(app: tauri::AppHandle, source: String, destination: String, pages: Option<String>, rotate: u32, password: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["organize-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--rotate".into(), rotate.to_string()];
    if let Some(pages) = pages { if !pages.trim().is_empty() { args.push("--pages".into()); args.push(pages); } }
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_converter(&app, args, destination, None).await
}

#[tauri::command]
async fn compress_pdf(app: tauri::AppHandle, source: String, destination: String, password: Option<String>, level: Option<String>, grayscale: Option<bool>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let level = level.unwrap_or_else(|| "lossless".into());
    if !["lossless", "high", "balanced", "smallest"].contains(&level.as_str()) { return Err(format!("未知压缩档位：{level}")); }
    let mut args = vec!["compress-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--level".into(), level];
    if grayscale.unwrap_or(false) { args.push("--grayscale".into()); }
    if let Some(password) = password { args.push(format!("--password={password}")); }
    let report = run_job(&app, args, destination, job_id).await?;
    if report.get("inputBytes").is_none() { return Err("无法读取压缩结果".into()); }
    Ok(report)
}

/// 水印、页码、页眉页脚：选项对象原样以 JSON 传给转换器 `stamp-pdf --options`。
#[tauri::command]
async fn stamp_pdf(app: tauri::AppHandle, source: String, destination: String, options: serde_json::Value, password: Option<String>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["stamp-pdf".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--options".into(), options.to_string()];
    if let Some(password) = password { if !password.is_empty() { args.push(format!("--password={password}")); } }
    run_job(&app, args, destination, job_id).await
}

/// 标注保存：注释清单写入临时 JSON（含签名图片 data URL，不含密码），由转换器 `annotate-pdf` 写成标准 PDF 注释。
#[tauri::command]
async fn annotate_pdf(app: tauri::AppHandle, source: String, destination: String, author: String, annotations: Vec<serde_json::Value>, password: Option<String>) -> Result<serde_json::Value, String> {
    if annotations.is_empty() { return Err("没有要保存的标注".into()); }
    let work = work_directory();
    fs::create_dir_all(&work).map_err(|error| format!("无法创建临时目录：{error}"))?;
    let spec = work.join("annotate.json");
    fs::write(&spec, serde_json::to_vec(&serde_json::json!({ "author": author, "annotations": annotations })).map_err(|error| error.to_string())?)
        .map_err(|error| format!("无法写入临时文件：{error}"))?;
    let mut args = vec!["annotate-pdf".into(), "--spec".into(), spec.to_string_lossy().to_string(), "--source".into(), source, "--destination".into(), destination.clone()];
    if let Some(password) = password { if !password.is_empty() { args.push(format!("--password={password}")); } }
    let result = run_converter(&app, args, destination, None).await;
    let _ = fs::remove_dir_all(&work);
    result
}

/// 轻量编辑：读取一页的文字行、图片与文档元数据（坐标为 PDF 用户空间）。
#[tauri::command]
async fn edit_pdf_inspect(app: tauri::AppHandle, source: String, page: u32, password: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["edit-inspect".into(), "--source".into(), source, "--page".into(), page.to_string()];
    if let Some(password) = password { if !password.is_empty() { args.push(format!("--password={password}")); } }
    Ok(last_json_line(&converter_output(&app, args, None).await?))
}

/// 编辑（v0.7.4）：列出可嵌入的系统字体家族（结果由转换器缓存到 %TEMP%\docbox-fonts-cache.json）。
#[tauri::command]
async fn edit_pdf_fonts(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    Ok(last_json_line(&converter_output(&app, vec!["edit-fonts".into()], None).await?))
}

/// 轻量编辑：操作清单写入临时 JSON（含图片 data URL，不含密码），转换器从原文件开始重放整份清单。
/// destination 为空时输出到编辑预览目录（每个原文件一个固定的预览文件，覆盖上一次预览）。
#[tauri::command]
async fn edit_pdf_apply(app: tauri::AppHandle, source: String, destination: Option<String>, ops: Vec<serde_json::Value>, password: Option<String>) -> Result<serde_json::Value, String> {
    let destination = match destination.filter(|value| !value.trim().is_empty()) {
        Some(value) => {
            if PathBuf::from(&value) == PathBuf::from(&source) { return Err("请另存为新文件，不要覆盖原文件".into()); }
            value
        }
        None => {
            let dir = std::env::temp_dir().join("docbox-edit-preview");
            fs::create_dir_all(&dir).map_err(|error| format!("无法创建预览目录：{error}"))?;
            let mut hasher = std::collections::hash_map::DefaultHasher::new();
            std::hash::Hash::hash(&source.to_lowercase(), &mut hasher);
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|value| value.as_millis()).unwrap_or(0);
            let key = std::hash::Hasher::finish(&hasher);
            // 清理同一原文件的旧预览（PDF.js 可能仍占用最近一份，删除失败时忽略）
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with(&format!("{key:016x}-")) { let _ = fs::remove_file(entry.path()); }
                }
            }
            dir.join(format!("{key:016x}-{stamp}.pdf")).to_string_lossy().to_string()
        }
    };
    let work = work_directory();
    fs::create_dir_all(&work).map_err(|error| format!("无法创建临时目录：{error}"))?;
    let spec = work.join("edit.json");
    fs::write(&spec, serde_json::to_vec(&serde_json::json!({ "ops": ops })).map_err(|error| error.to_string())?)
        .map_err(|error| format!("无法写入临时文件：{error}"))?;
    let mut args = vec!["edit-apply".into(), "--spec".into(), spec.to_string_lossy().to_string(), "--source".into(), source, "--destination".into(), destination.clone()];
    if let Some(password) = password { if !password.is_empty() { args.push(format!("--password={password}")); } }
    let result = run_converter(&app, args, destination, None).await;
    let _ = fs::remove_dir_all(&work);
    result
}

#[derive(serde::Deserialize, Serialize, Clone)]
struct SignatureEntry {
    id: String,
    name: String,
    kind: String,
    created: u64,
    #[serde(default)]
    path: String,
}

fn signature_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|error| format!("无法定位应用数据目录：{error}"))?.join("signatures");
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建签名目录：{error}"))?;
    Ok(dir)
}

fn read_signature_index(dir: &Path) -> Vec<SignatureEntry> {
    let mut entries: Vec<SignatureEntry> = fs::read(dir.join("index.json")).ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    entries.retain(|entry| dir.join(format!("{}.png", entry.id)).is_file());
    for entry in entries.iter_mut() { entry.path = dir.join(format!("{}.png", entry.id)).to_string_lossy().to_string(); }
    entries
}

fn write_signature_index(dir: &Path, entries: &[SignatureEntry]) -> Result<(), String> {
    fs::write(dir.join("index.json"), serde_json::to_vec_pretty(entries).map_err(|error| error.to_string())?).map_err(|error| format!("无法保存签名列表：{error}"))
}

/// 本地签名库：PNG 文件 + index.json，存放在应用数据目录 signatures\ 下，最多 12 个。
#[tauri::command]
fn list_signatures(app: tauri::AppHandle) -> Result<Vec<SignatureEntry>, String> {
    Ok(read_signature_index(&signature_dir(&app)?))
}

#[tauri::command]
fn save_signature(app: tauri::AppHandle, name: String, kind: String, png: Vec<u8>) -> Result<Vec<SignatureEntry>, String> {
    if png.len() < 8 || &png[..8] != b"\x89PNG\r\n\x1a\n" { return Err("签名图片格式无效".into()); }
    if png.len() > 8 * 1024 * 1024 { return Err("签名图片过大".into()); }
    let dir = signature_dir(&app)?;
    let created = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|value| value.as_millis() as u64).unwrap_or(0);
    let id = format!("sig-{created}");
    fs::write(dir.join(format!("{id}.png")), &png).map_err(|error| format!("无法保存签名：{error}"))?;
    let mut entries = read_signature_index(&dir);
    entries.insert(0, SignatureEntry { id, name: name.chars().take(40).collect(), kind, created, path: String::new() });
    for removed in entries.split_off(entries.len().min(12)) { let _ = fs::remove_file(dir.join(format!("{}.png", removed.id))); }
    write_signature_index(&dir, &entries)?;
    Ok(read_signature_index(&dir))
}

#[tauri::command]
fn delete_signature(app: tauri::AppHandle, id: String) -> Result<Vec<SignatureEntry>, String> {
    if !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-') { return Err("签名编号无效".into()); }
    let dir = signature_dir(&app)?;
    let _ = fs::remove_file(dir.join(format!("{id}.png")));
    let entries: Vec<SignatureEntry> = read_signature_index(&dir).into_iter().filter(|entry| entry.id != id).collect();
    write_signature_index(&dir, &entries)?;
    Ok(entries)
}

/// 签名“导入图片”：读取用户选择的图片（任意磁盘；只限图片扩展名、20 MB 以内）。
#[tauri::command]
fn read_image_file(path: String) -> Result<Vec<u8>, String> {
    let file = PathBuf::from(&path);
    let extension = file.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "webp", "bmp", "gif"].contains(&extension.as_str()) { return Err("只支持 PNG、JPG、WebP、BMP、GIF 图片".into()); }
    let size = fs::metadata(&file).map_err(|error| format!("无法读取图片：{error}"))?.len();
    if size > 20 * 1024 * 1024 { return Err("图片超过 20 MB".into()); }
    fs::read(&file).map_err(|error| format!("无法读取图片：{error}"))
}

#[tauri::command]
async fn pdf_to_text(app: tauri::AppHandle, source: String, destination: String, format: String, password: Option<String>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["pdf-to-text".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--format".into(), format];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

fn file_label(source: &str) -> String {
    Path::new(source).file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_else(|| source.to_string())
}

fn work_directory() -> PathBuf {
    let base = std::env::var_os("FNT_TEMP_PATH").map(PathBuf::from).filter(|path| path.is_dir()).unwrap_or_else(std::env::temp_dir);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|value| value.as_nanos()).unwrap_or(0);
    base.join(format!("docbox-topdf-{}-{stamp}", std::process::id()))
}

/// 单个文件转 PDF：Office/CSV 由转换器按引擎链处理；需要打印的（HTML/Markdown/TXT、内置简易版式/表格）由 WebView2 打印。
async fn convert_one_to_pdf(app: &tauri::AppHandle, source: &str, destination: &Path, work: &Path, job: Option<&JobCtx>) -> Result<serde_json::Value, String> {
    let args = vec!["prepare-pdf".into(), "--source".into(), source.to_string(), "--destination".into(), destination.to_string_lossy().to_string(), "--work-dir".into(), work.to_string_lossy().to_string()];
    let report = last_json_line(&converter_output(app, args, job).await?);
    if report.get("kind").and_then(|value| value.as_str()) == Some("html") {
        if let Some(ctx) = job {
            if ctx.is_cancelled(app) { return Err(CANCELLED.into()); }
            ctx.stage(app, "print", "正在打印成 PDF…", Some(60.0));
        }
        let html = report.get("html").and_then(|value| value.as_str()).ok_or("转换器未返回 HTML 路径")?;
        let landscape = report.get("landscape").and_then(|value| value.as_bool()).unwrap_or(false);
        #[cfg(windows)]
        webview_print::print_html_to_pdf(app, Path::new(html), destination, landscape).await?;
        #[cfg(not(windows))]
        { let _ = (html, landscape); return Err("当前系统不支持 WebView2 打印".into()); }
    }
    if !destination.is_file() { return Err("未生成 PDF".into()); }
    Ok(report)
}

/// 文件转 PDF（单个或按顺序合并）。返回 `{ destination, notices, engines }`。
/// 没有可用引擎时（PPT/PPTX、旧格式）错误信息以 `UNSUPPORTED:<code>:<说明>` 开头，前端据此标记“已跳过”。
#[tauri::command]
async fn files_to_pdf(app: tauri::AppHandle, sources: Vec<String>, destination: String, job_id: Option<String>) -> Result<serde_json::Value, String> {
    if sources.is_empty() { return Err("至少选择一个文件".into()); }
    validate_batch_inputs(sources.clone())?;
    let job_id = job_id.filter(|value| !value.is_empty());
    let _guard = match &job_id { Some(id) => Some(begin_job(&app, id)?), None => None };
    let target_existed = PathBuf::from(&destination).exists();
    let work = work_directory();
    fs::create_dir_all(&work).map_err(|error| format!("无法创建临时文件夹：{error}"))?;
    let result = async {
        let target = PathBuf::from(&destination);
        let mut notices: Vec<serde_json::Value> = Vec::new();
        let mut engines: Vec<serde_json::Value> = Vec::new();
        let mut parts: Vec<String> = Vec::new();
        let multiple = sources.len() > 1;
        for (index, source) in sources.iter().enumerate() {
            let part = work.join(format!("{index:05}.pdf"));
            let name = file_label(source);
            let ctx = job_id.as_deref().map(|id| if multiple { JobCtx::for_file(id, index, sources.len()) } else { JobCtx::new(id) });
            if let Some(ctx) = &ctx {
                if ctx.is_cancelled(&app) { return Err(CANCELLED.to_string()); }
                // 单个文件不发这一条：Office 阶段没有页进度，界面保持估算进度，避免进度条停在 0%
                if multiple { ctx.stage(&app, "file", &format!("正在转换 {}/{}：{name}", index + 1, sources.len()), Some(0.0)); }
            }
            let report = convert_one_to_pdf(&app, source, &part, &work.join(format!("w{index:05}")), ctx.as_ref()).await
                .map_err(|error| if multiple && !error.contains("UNSUPPORTED:") && error != CANCELLED { format!("{name}：{error}") } else { error })?;
            if let Some(items) = report.get("notices").and_then(|value| value.as_array()) {
                for item in items {
                    let mut item = item.clone();
                    if multiple { item["file"] = serde_json::Value::String(name.clone()); }
                    notices.push(item);
                }
            }
            engines.push(serde_json::json!({ "file": name, "engine": report.get("engine"), "engineLabel": report.get("engineLabel") }));
            parts.push(part.to_string_lossy().to_string());
        }
        if multiple {
            let mut args = vec!["merge-pdf".to_string(), "--destination".to_string(), destination.clone()];
            for part in &parts { args.push("--source".into()); args.push(part.clone()); }
            let ctx = job_id.as_deref().map(JobCtx::new);
            if let Some(ctx) = &ctx { ctx.stage(&app, "merge", "正在合并…", Some(96.0)); }
            converter_output(&app, args, ctx.as_ref()).await?;
        } else {
            if let Some(parent) = target.parent() { fs::create_dir_all(parent).map_err(|error| error.to_string())?; }
            copy_atomically(Path::new(&parts[0]), &target)?;
        }
        Ok(serde_json::json!({ "destination": destination, "notices": notices, "engines": engines }))
    }.await;
    let _ = fs::remove_dir_all(&work);
    cleanup_cancelled(result, Path::new(&destination), target_existed)
}

#[tauri::command]
async fn conversion_engine_status(app: tauri::AppHandle, cache: tauri::State<'_, EngineCache>, refresh: Option<bool>) -> Result<serde_json::Value, String> {
    if !refresh.unwrap_or(false) {
        if let Some(value) = cache.0.lock().map_err(|_| "引擎缓存不可用")?.clone() { return Ok(value); }
    }
    // 检测只读注册表，正常一两秒内结束；转换器被杀毒软件拦截或卡住时不能让界面一直停在“检测中”
    let output = match tokio::time::timeout(std::time::Duration::from_secs(60), converter_output(&app, vec!["engine-status".into()], None)).await {
        Ok(result) => result.map_err(|error| if error.trim().is_empty() { "转换组件异常退出，没有返回信息".to_string() } else { error })?,
        Err(_) => return Err("转换组件 60 秒内没有响应".into()),
    };
    let status = last_json_line(&output);
    if status.get("engines").is_none() { return Err("转换组件没有返回引擎状态".into()); }
    *cache.0.lock().map_err(|_| "引擎缓存不可用")? = Some(status.clone());
    Ok(status)
}

#[tauri::command]
async fn pdf_to_images(app: tauri::AppHandle, source: String, destination: String, dpi: u32, format: String, password: Option<String>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["pdf-to-images".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--dpi".into(), dpi.to_string(), "--format".into(), format];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn pdf_to_word(app: tauri::AppHandle, source: String, destination: String, password: Option<String>, mode: Option<String>, ocr: Option<String>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mode = mode.unwrap_or_else(|| "layout".into());
    let ocr = ocr.unwrap_or_else(|| "auto".into());
    if !["layout", "text"].contains(&mode.as_str()) { return Err(format!("未知还原方式：{mode}")); }
    if !["auto", "off"].contains(&ocr.as_str()) { return Err(format!("未知 OCR 选项：{ocr}")); }
    let mut args = vec!["pdf-to-word".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--mode".into(), mode, "--ocr".into(), ocr];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn ocr_document(app: tauri::AppHandle, source: String, destination: String, format: String, password: Option<String>, min_confidence: f64, merge_lines: Option<bool>, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["ocr-document".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--format".into(), format, "--min-confidence".into(), min_confidence.to_string()];
    if merge_lines.unwrap_or(false) { args.push("--merge-lines".into()); }
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn pdf_to_excel(app: tauri::AppHandle, source: String, destination: String, password: Option<String>, min_confidence: f64, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["pdf-to-excel".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--min-confidence".into(), min_confidence.to_string()];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

#[tauri::command]
async fn pdf_to_ppt(app: tauri::AppHandle, source: String, destination: String, password: Option<String>, dpi: u32, job_id: Option<String>) -> Result<serde_json::Value, String> {
    let mut args = vec!["pdf-to-ppt".into(), "--source".into(), source, "--destination".into(), destination.clone(), "--dpi".into(), dpi.to_string()];
    if let Some(password) = password { args.push(format!("--password={password}")); }
    run_job(&app, args, destination, job_id).await
}

/// 从启动参数中找出要打开的 PDF（相对路径按 cwd 解析）。
fn pdf_from_args<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Option<String> {
    args.into_iter().skip(1).filter(|value| !value.starts_with('-')).map(PathBuf::from)
        .map(|path| if path.is_absolute() { path } else { cwd.join(path) })
        .find(|path| path.extension().map(|value| value.eq_ignore_ascii_case("pdf")).unwrap_or(false) && path.is_file())
        .map(|path| path.to_string_lossy().to_string())
}

/// v0.7.1 启动动画：只看不取，带 PDF 路径启动时覆盖层改为静态淡入淡出。
#[tauri::command]
fn has_launch_file(state: tauri::State<'_, LaunchFile>) -> bool {
    state.0.lock().map(|value| value.is_some()).unwrap_or(false)
}

#[tauri::command]
fn take_launch_file(state: tauri::State<'_, LaunchFile>) -> Option<String> {
    state.0.lock().ok().and_then(|mut value| value.take())
}

/// 阅读器读取 asset 范围以外的 PDF（如其他磁盘、U 盘）前临时放行该文件；只放行存在的 .pdf 文件。
#[tauri::command]
fn allow_reader_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    let is_pdf = path.extension().map(|value| value.eq_ignore_ascii_case("pdf")).unwrap_or(false);
    if !is_pdf || !path.is_file() { return Err("只能打开存在的 PDF 文件".into()); }
    app.asset_protocol_scope().allow_file(&path).map_err(|error| error.to_string())
}

#[cfg(windows)]
#[tauri::command]
fn pdf_association_status() -> file_assoc::AssociationStatus { file_assoc::status() }

/// 开启：注册为可选 PDF 程序并打开系统“默认应用”页面让用户选择；关闭：删除注册。
#[cfg(windows)]
#[tauri::command]
fn set_pdf_association(enabled: bool, open_settings: Option<bool>) -> Result<file_assoc::AssociationStatus, String> {
    if enabled {
        file_assoc::register()?;
        if open_settings.unwrap_or(true) { file_assoc::open_default_apps_settings()?; }
    } else {
        file_assoc::unregister()?;
    }
    Ok(file_assoc::status())
}

/// 自定义标题栏：悬停最大化按钮时显示 Windows 11 贴靠布局浮层。
#[tauri::command]
fn show_snap_layouts() -> Result<(), String> {
    #[cfg(windows)]
    { window_chrome::show_snap_layouts() }
    #[cfg(not(windows))]
    { Ok(()) }
}

/// 鼠标回到内容区时关闭仍打开的贴靠布局浮层。
#[tauri::command]
fn hide_snap_layouts() -> Result<(), String> {
    #[cfg(windows)]
    { window_chrome::hide_snap_layouts() }
    #[cfg(not(windows))]
    { Ok(()) }
}

#[cfg(windows)]
#[tauri::command]
fn open_default_apps_settings() -> Result<(), String> { file_assoc::open_default_apps_settings() }

#[derive(serde::Deserialize, Serialize)]
struct ComposeItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<u32>,
    #[serde(default)]
    rotate: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    blank: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<f64>,
}

/// 页面管理：按操作清单（源文件/页号/旋转，或空白页）一次生成新 PDF。清单写入临时 JSON（不含密码），用完删除。
#[tauri::command]
async fn compose_pdf(app: tauri::AppHandle, sources: Vec<String>, passwords: Vec<Option<String>>, items: Vec<ComposeItem>, destination: String) -> Result<serde_json::Value, String> {
    if items.is_empty() { return Err("没有可保存的页面".into()); }
    let work = work_directory();
    fs::create_dir_all(&work).map_err(|error| format!("无法创建临时目录：{error}"))?;
    let spec = work.join("compose.json");
    fs::write(&spec, serde_json::to_vec(&serde_json::json!({ "sources": sources, "items": items })).map_err(|error| error.to_string())?)
        .map_err(|error| format!("无法写入临时文件：{error}"))?;
    let mut args = vec!["compose-pdf".into(), "--spec".into(), spec.to_string_lossy().to_string(), "--destination".into(), destination.clone()];
    for index in 0..sources.len() {
        args.push(format!("--password={}", passwords.get(index).cloned().flatten().unwrap_or_default()));
    }
    let result = run_converter(&app, args, destination, None).await;
    let _ = fs::remove_dir_all(&work);
    result
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let launch = LaunchFile(Mutex::new(pdf_from_args(std::env::args(), &cwd)));
    tauri::Builder::default()
        // 已在运行时双击其他 PDF：交给现有窗口打开，不再开第二个实例
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            use tauri::Emitter;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(path) = pdf_from_args(argv, Path::new(&cwd)) { let _ = app.emit("open-pdf", path); }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .manage(EngineCache::default())
        .manage(ConvertJobs::default())
        .manage(launch)
        .invoke_handler(tauri::generate_handler![build_identity, configure_resource_paths, reveal_path, open_result, list_supported_files, expand_dropped_paths, validate_batch_inputs, resolve_output_path, read_preview_text, merge_images_to_pdf, images_to_scan_pdf, merge_pdfs, split_pdf, encrypt_pdf, decrypt_pdf, organize_pdf, compress_pdf, stamp_pdf, pdf_to_text, files_to_pdf, conversion_engine_status, pdf_to_images, pdf_to_word, ocr_document, pdf_to_excel, pdf_to_ppt, take_launch_file, has_launch_file, allow_reader_file, cancel_conversion, compose_pdf, annotate_pdf, edit_pdf_inspect, edit_pdf_fonts, edit_pdf_apply, list_signatures, save_signature, delete_signature, read_image_file, pdf_association_status, set_pdf_association, open_default_apps_settings, show_snap_layouts, hide_snap_layouts])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
