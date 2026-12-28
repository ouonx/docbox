//! v0.7.1 自定义标题栏：无边框窗口没有系统最大化按钮，
//! 悬停 DocBox 自己的最大化按钮时，用 Win+Z 请求 Windows 11 的贴靠布局浮层。
//! 只在 DocBox 是前台窗口时发送（前端也会先检查窗口是否有焦点）。
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_ESCAPE, VK_LWIN};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 } },
    }
}

pub fn show_snap_layouts() -> Result<(), String> {
    unsafe {
        let foreground = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(foreground, Some(&mut pid));
        if pid != std::process::id() {
            return Ok(());
        }
        let z = VIRTUAL_KEY(0x5A);
        let inputs = [key(VK_LWIN, false), key(z, false), key(z, true), key(VK_LWIN, true)];
        if SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) != inputs.len() as u32 {
            return Err("无法显示贴靠布局".into());
        }
    }
    Ok(())
}

/// 浮层由 Win+Z 打开，鼠标移开不会自动消失：鼠标回到 DocBox 内容区时由前端调用，
/// 只在前台已不是 DocBox（即浮层正打开）时发送 Esc 关闭它。
pub fn hide_snap_layouts() -> Result<(), String> {
    unsafe {
        let foreground = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(foreground, Some(&mut pid));
        if pid == std::process::id() {
            return Ok(());
        }
        let inputs = [key(VK_ESCAPE, false), key(VK_ESCAPE, true)];
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}
