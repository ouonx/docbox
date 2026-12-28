//! HTML → PDF：用隐藏的 WebView2 窗口调用 ICoreWebView2_7::PrintToPdf（v0.7 P0-3）。
//!
//! - 窗口不可见、不在任务栏，标签以 `print-` 开头，不在任何 capability 中，因此页面无法调用应用命令。
//! - 导航前通过 ICoreWebView2Settings 关闭脚本：用户 HTML 中的脚本不会执行。
//! - 页面加载完成（NavigationCompleted）后再打印，确保本地图片、字体已加载。
//! - 离线：拦截所有非 file:// 的子资源请求（远程图片、CSS、字体等返回 403），并取消跳往非本地地址的导航（含 meta refresh）。（v0.7.3）

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
};
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
use webview2_com::{take_pwstr, NavigationStartingEventHandler, PrintToPdfCompletedHandler, WebResourceRequestedEventHandler};
use windows_core::{Interface, HSTRING, PWSTR};

/// 打印窗口只允许本地文件与内联数据；其余（http/https/ws 等）一律拦截。
fn is_local_uri(uri: &str) -> bool {
    let lower = uri.trim_start().to_ascii_lowercase();
    ["file:", "data:", "blob:", "about:"].iter().any(|scheme| lower.starts_with(scheme))
}

static NEXT_PRINT_WINDOW: AtomicU64 = AtomicU64::new(1);

const LOAD_TIMEOUT: Duration = Duration::from_secs(90);
const PRINT_TIMEOUT: Duration = Duration::from_secs(300);

pub async fn print_html_to_pdf(app: &AppHandle, html: &Path, destination: &Path, landscape: bool) -> Result<(), String> {
    let url = Url::from_file_path(html).map_err(|_| format!("无效的 HTML 路径：{}", html.display()))?;
    let label = format!("print-{}", NEXT_PRINT_WINDOW.fetch_add(1, Ordering::Relaxed));
    let (load_tx, mut load_rx) = tauri::async_runtime::channel::<()>(4);
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External("about:blank".parse().unwrap()))
        .title("DocBox 打印")
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .inner_size(900.0, 1200.0)
        .on_page_load(move |_window, payload| {
            if payload.event() == PageLoadEvent::Finished && payload.url().scheme() == "file" {
                let _ = load_tx.try_send(());
            }
        })
        .build()
        .map_err(|error| format!("无法创建打印窗口：{error}"))?;

    let result = async {
        // 关闭脚本后再导航到目标文件
        let (nav_tx, mut nav_rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
        let target = url.to_string();
        window
            .with_webview(move |webview| {
                let outcome = (|| -> windows_core::Result<()> {
                    unsafe {
                        let core = webview.controller().CoreWebView2()?;
                        let settings = core.Settings()?;
                        settings.SetIsScriptEnabled(false)?;
                        settings.SetAreDefaultContextMenusEnabled(false)?;
                        settings.SetAreDevToolsEnabled(false)?;
                        // 离线：子资源请求只放行本地文件，其余返回 403（不发出网络请求）
                        let environment = webview.environment().clone();
                        core.AddWebResourceRequestedFilter(&HSTRING::from("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
                        let mut token = 0i64;
                        core.add_WebResourceRequested(
                            &WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
                                let Some(args) = args else { return Ok(()) };
                                let mut uri = PWSTR::null();
                                args.Request()?.Uri(&mut uri)?;
                                if !is_local_uri(&take_pwstr(uri)) {
                                    let response = environment.CreateWebResourceResponse(None::<&windows::Win32::System::Com::IStream>, 403, &HSTRING::from("Blocked"), &HSTRING::from(""))?;
                                    args.SetResponse(&response)?;
                                }
                                Ok(())
                            })),
                            &mut token,
                        )?;
                        // 离线：取消跳往非本地地址的导航（链接、meta refresh 等）
                        core.add_NavigationStarting(
                            &NavigationStartingEventHandler::create(Box::new(|_sender, args| {
                                let Some(args) = args else { return Ok(()) };
                                let mut uri = PWSTR::null();
                                args.Uri(&mut uri)?;
                                if !is_local_uri(&take_pwstr(uri)) { args.SetCancel(true)?; }
                                Ok(())
                            })),
                            &mut token,
                        )?;
                        core.Navigate(&HSTRING::from(target.as_str()))?;
                    }
                    Ok(())
                })();
                let _ = nav_tx.try_send(outcome.map_err(|error| format!("无法打开待打印页面：{error}")));
            })
            .map_err(|error| error.to_string())?;
        nav_rx.recv().await.ok_or("打印窗口已关闭")??;
        tokio_timeout(LOAD_TIMEOUT, load_rx.recv()).await.map_err(|_| "等待页面加载超时".to_string())?;
        // 给排版与字体一点时间稳定
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(300))).await.ok();

        let (print_tx, mut print_rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
        let output = destination.to_string_lossy().to_string();
        window
            .with_webview(move |webview| {
                let failure = print_tx.clone();
                let outcome = (|| -> windows_core::Result<()> {
                    unsafe {
                        let core = webview.controller().CoreWebView2()?.cast::<ICoreWebView2_7>()?;
                        let environment = webview.environment().cast::<ICoreWebView2Environment6>()?;
                        let settings = environment.CreatePrintSettings()?;
                        // A4，四周约 15mm；打印背景色；不加浏览器页眉页脚
                        settings.SetOrientation(if landscape { COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE } else { COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT })?;
                        settings.SetPageWidth(8.27)?;
                        settings.SetPageHeight(11.69)?;
                        settings.SetMarginTop(0.6)?;
                        settings.SetMarginBottom(0.6)?;
                        settings.SetMarginLeft(0.6)?;
                        settings.SetMarginRight(0.6)?;
                        settings.SetShouldPrintBackgrounds(true)?;
                        settings.SetShouldPrintHeaderAndFooter(false)?;
                        let done = print_tx.clone();
                        let handler = PrintToPdfCompletedHandler::create(Box::new(move |status: windows_core::Result<()>, success: bool| {
                            let _ = done.try_send(match status {
                                Ok(()) if success => Ok(()),
                                Ok(()) => Err("WebView2 打印未成功（可能是输出路径不可写）".to_string()),
                                Err(error) => Err(format!("WebView2 打印失败：{error}")),
                            });
                            Ok(())
                        }));
                        core.PrintToPdf(&HSTRING::from(output.as_str()), &settings, &handler)?;
                    }
                    Ok(())
                })();
                if let Err(error) = outcome {
                    let _ = failure.try_send(Err(format!("WebView2 不支持 PrintToPdf：{error}")));
                }
            })
            .map_err(|error| error.to_string())?;
        tokio_timeout(PRINT_TIMEOUT, print_rx.recv()).await.map_err(|_| "WebView2 打印超时".to_string())?.ok_or("打印窗口已关闭")??;
        if !destination.is_file() {
            return Err("WebView2 未生成 PDF".to_string());
        }
        Ok(())
    }
    .await;
    let _ = window.destroy();
    result
}

async fn tokio_timeout<F: std::future::Future>(duration: Duration, future: F) -> Result<F::Output, ()> {
    tokio::time::timeout(duration, future).await.map_err(|_| ())
}
