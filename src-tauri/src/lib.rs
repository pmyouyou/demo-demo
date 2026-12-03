//! SmartPets · 主进程骨架（全部自写）。
//!
//! 承担三件事：
//! 1. 透明置顶的宠物浮窗 + 指标面板 + 设置总面板；
//! 2. 宠物与面板的"一组"关系：拖面板会带上宠物，拖宠物只挪它自己；
//! 3. 把面板相对宠物的方位（dx/dy）广播给宠物窗口，眼睛据此转焦点。

mod config;
mod health;

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, WindowEvent};

/// 宠物与面板的成对状态：上一次面板位置 + 程序摆位时的静音开关。
struct PairState {
    last_metrics: Mutex<Option<(i32, i32)>>,
    last_pet: Mutex<Option<(i32, i32)>>,
    arranging: AtomicBool,
    /// 面板最后一次被拖动的时间（毫秒时间戳），用来判断"手松开了没有"
    last_drag_ms: Mutex<u128>,
}

#[derive(Clone, Serialize)]
struct Gaze {
    dx: f64,
    dy: f64,
}

#[tauri::command]
fn health_snapshot(state: tauri::State<'_, health::HealthState>) -> health::SnapshotView {
    // 优先用内存里的最新快照；进程刚起来时回退读磁盘缓存
    let snap = state
        .latest
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(health::read_cache);
    snap.with_freshness(health::now_epoch())
}

#[tauri::command]
fn load_config() -> Option<serde_json::Value> {
    config::load()
}

#[tauri::command]
fn save_config(config: serde_json::Value) -> Result<(), String> {
    config::save(&config)
}

/// 点击宠物 / 齿轮都走这里：面板开着就收起，没开就弹出来。
#[tauri::command]
fn open_settings(app: tauri::AppHandle) -> Result<(), String> {
    let win = app.get_webview_window("settings").ok_or("设置窗不存在")?;
    if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
        return win.hide().map_err(|e| e.to_string());
    }
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())
}


/// 毫秒时间戳，只用来判断"多久没动静"
fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 面板与宠物的舒适距离：超过这个距离就慢慢往回靠
const COMFORT_DIST: f64 = 150.0;

/// 卡片四周留给投影的透明白边（逻辑像素，与 style.css 的 12px 保持一致）
const CARD_PAD: f64 = 12.0;

/// 用户把面板拖远后撒手，面板会一小步一小步回到宠物脚下。
/// 手还按着（700ms 内有移动）就不动它，避免和拖动打架。
fn ease_panel_home(app: &tauri::AppHandle) {
    let (Some(pet), Some(panel)) = (
        app.get_webview_window("pet"),
        app.get_webview_window("metrics"),
    ) else {
        return;
    };
    let Some(st) = app.try_state::<PairState>() else { return };
    if st.arranging.load(Ordering::SeqCst) {
        return;
    }
    if now_ms().saturating_sub(*st.last_drag_ms.lock().unwrap()) < 700 {
        return;
    }
    let (Ok(pp), Ok(ps)) = (pet.outer_position(), pet.outer_size()) else {
        return;
    };
    let (Ok(cp), Ok(cs)) = (panel.outer_position(), panel.outer_size()) else {
        return;
    };

    // 目标位：面板正对宠物下方，卡片上沿贴着宠物的脚（窗口上沿还要让出投影留白）
    let pad = (CARD_PAD * ps.width as f64 / 340.0).round() as i32;
    let target_x = pp.x + ps.width as i32 / 2 - cs.width as i32 / 2;
    let target_y = pp.y + ps.height as i32 - 40 - pad;
    let dx = (target_x - cp.x) as f64;
    let dy = (target_y - cp.y) as f64;
    let dist = (dx * dx + dy * dy).sqrt();
    if dist < COMFORT_DIST {
        return;
    }
    // 一步走 18%，最多 14px，看起来像被轻轻牵回去
    let step = (dist * 0.18).min(14.0) / dist;
    let nx = cp.x + (dx * step).round() as i32;
    let ny = cp.y + (dy * step).round() as i32;
    st.arranging.store(true, Ordering::SeqCst);
    let _ = panel.set_position(PhysicalPosition::new(nx, ny));
    st.arranging.store(false, Ordering::SeqCst);
    *st.last_metrics.lock().unwrap() = Some((nx, ny));
}

/// 宠物图底部本身的空余（物理像素近似），让卡片上沿落到猫脚上而不是窗口边
const PET_FOOT_INSET: i32 = 40;

/// 面板改尺寸：整组「猫 + 面板」贴着工作区底边码放。
/// - 面板底边钉在工作区底部（用户把面板拖到别处时不动它，只按它自己的底边长）
/// - 面板长高后，猫跟着上移，间距恒定，谁都不出屏
#[tauri::command]
fn resize_metrics(app: tauri::AppHandle, width: f64, height: f64) -> Result<(), String> {
    let win = app.get_webview_window("metrics").ok_or("面板不存在")?;
    let sf = win.scale_factor().map_err(|e| e.to_string())?;
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        win.set_size(LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
        return Ok(());
    };
    let old_bottom = pos.y + size.height as i32;
    win.set_size(LogicalSize::new(width, height)).map_err(|e| e.to_string())?;

    let new_h = (height * sf).round() as i32;
    let new_w = (width * sf).round() as i32;
    let margin = (8.0 * sf).round() as i32;
    let pad = (CARD_PAD * sf).round() as i32;

    let area = work_area(&win);
    let mut x = pos.x;
    // 判断面板是不是本来就贴着屏幕底边：是就精确钉住底边，避免每次都从「当前底边」往上漂
    let mut y = old_bottom - new_h;
    if let Some((mx, my, mw, mh)) = area {
        let dock_bottom = my + mh - margin;
        if (old_bottom - dock_bottom).abs() <= 4 {
            y = dock_bottom - new_h;
        }
        x = x.clamp(mx + margin, (mx + mw - new_w - margin).max(mx + margin));
        y = y.clamp(my + margin, (my + mh - new_h - margin).max(my + margin));
    }

    let st_state = app.try_state::<PairState>();
    if let Some(st) = &st_state {
        st.arranging.store(true, Ordering::SeqCst);
        *st.last_metrics.lock().unwrap() = Some((x, y));
    }
    let _ = win.set_position(PhysicalPosition::new(x, y));

    // 猫跟着面板走：猫脚（窗口下沿 - 图内空余）落在卡片上沿稍上方
    if let Some(pet) = app.get_webview_window("pet") {
        if let (Ok(pp), Ok(ps)) = (pet.outer_position(), pet.outer_size()) {
            let mut ny = y + pad + PET_FOOT_INSET - ps.height as i32;
            if let Some((_, my, _, _)) = area {
                ny = ny.max(my + margin);
            }
            if ny != pp.y {
                let _ = pet.set_position(PhysicalPosition::new(pp.x, ny));
            }
        }
    }

    if let Some(st) = &st_state {
        st.arranging.store(false, Ordering::SeqCst);
    }
    emit_gaze(&app);
    Ok(())
}

#[tauri::command]
fn pet_quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn pet_set_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    let win = app.get_webview_window("pet").ok_or("窗口不存在")?;
    if visible {
        win.show().map_err(|e| e.to_string())
    } else {
        win.hide().map_err(|e| e.to_string())
    }
}

/// 屏幕工作区（物理像素），用来把两个窗口都关在屏幕里。
fn work_area(win: &tauri::WebviewWindow) -> Option<(i32, i32, i32, i32)> {
    let mon = win.current_monitor().ok().flatten()?;
    let pos = mon.position();
    let size = mon.size();
    Some((pos.x, pos.y, size.width as i32, size.height as i32))
}

/// 把窗口拉回屏幕内（留 12px 余量），用户拖到边外也不会丢。
fn clamp_into_screen(win: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    let Some((mx, my, mw, mh)) = work_area(win) else {
        return;
    };
    let margin = 12;
    let max_x = mx + mw - size.width as i32 - margin;
    let max_y = my + mh - size.height as i32 - margin;
    let x = pos.x.clamp(mx + margin, max_x.max(mx + margin));
    let y = pos.y.clamp(my + margin, max_y.max(my + margin));
    if x != pos.x || y != pos.y {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}

/// 宠物中心 → 面板中心的归一化方向，供眼睛跟随。
fn emit_gaze(app: &tauri::AppHandle) {
    let (Some(pet), Some(panel)) = (
        app.get_webview_window("pet"),
        app.get_webview_window("metrics"),
    ) else {
        return;
    };
    let (Ok(pp), Ok(ps)) = (pet.outer_position(), pet.outer_size()) else {
        return;
    };
    let (Ok(cp), Ok(cs)) = (panel.outer_position(), panel.outer_size()) else {
        return;
    };

    let pcx = pp.x as f64 + ps.width as f64 / 2.0;
    let pcy = pp.y as f64 + ps.height as f64 / 2.0;
    let ccx = cp.x as f64 + cs.width as f64 / 2.0;
    let ccy = cp.y as f64 + cs.height as f64 / 2.0;

    // 260px 之外就算"极限看向那边"，再远也不会翻白眼
    let dx = ((ccx - pcx) / 260.0).clamp(-1.0, 1.0);
    let dy = ((ccy - pcy) / 260.0).clamp(-1.0, 1.0);
    let _ = app.emit_to("pet", "smartpets://gaze", Gaze { dx, dy });
}

/// 按主屏工作区把宠物与指标卡片摆到右下角：宠物在上、卡片在下，留出边距。
fn arrange_windows(app: &tauri::AppHandle) {
    let base = app
        .get_webview_window("metrics")
        .or_else(|| app.get_webview_window("pet"));
    let Some(win) = base else { return };
    let Ok(Some(mon)) = win.current_monitor() else {
        return;
    };

    let s = mon.size();
    let sf = mon.scale_factor();
    let px = |v: f64| (v * sf).round() as i32;

    let margin_r = px(48.0);
    let margin_b = px(56.0);
    // 卡片高度随维度数量变化，按窗口真实尺寸算，别写死
    let (card_w, card_h) = app
        .get_webview_window("metrics")
        .and_then(|w| w.outer_size().ok())
        .map(|sz| (sz.width as i32, sz.height as i32))
        .unwrap_or((px(360.0), px(136.0)));
    let (pet_w, pet_h) = app
        .get_webview_window("pet")
        .and_then(|w| w.outer_size().ok())
        .map(|sz| (sz.width as i32, sz.height as i32))
        .unwrap_or((px(340.0), px(340.0)));

    if let Some(st) = app.try_state::<PairState>() {
        st.arranging.store(true, Ordering::SeqCst);
    }

    if let Some(w) = app.get_webview_window("metrics") {
        let x = s.width as i32 - card_w - margin_r;
        let y = s.height as i32 - card_h - margin_b;
        let _ = w.set_position(PhysicalPosition::new(x, y));
        if let Some(st) = app.try_state::<PairState>() {
            *st.last_metrics.lock().unwrap() = Some((x, y));
        }
    }
    if let Some(w) = app.get_webview_window("pet") {
        // 宠物站在卡片左上方，脚底正好落在卡片上边之上一点
        let pad = px(CARD_PAD);
        let x = s.width as i32 - card_w - margin_r + (card_w - pet_w) / 2;
        let y = s.height as i32 - card_h - margin_b - pet_h + px(40.0) + pad;
        let _ = w.set_position(PhysicalPosition::new(x, y));
        if let Some(st) = app.try_state::<PairState>() {
            *st.last_pet.lock().unwrap() = Some((x, y));
        }
    }

    if let Some(st) = app.try_state::<PairState>() {
        st.arranging.store(false, Ordering::SeqCst);
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(PairState {
            last_metrics: Mutex::new(None),
            last_pet: Mutex::new(None),
            arranging: AtomicBool::new(false),
            last_drag_ms: Mutex::new(0),
        })
        .manage(health::HealthState::default())
        .invoke_handler(tauri::generate_handler![
            health_snapshot,
            load_config,
            save_config,
            open_settings,
            pet_quit,
            pet_set_visible,
            resize_metrics
        ])
        .setup(|app| {
            // 健康快照接收端：只监听回环，先起线程再建窗口
            let token = config::load()
                .and_then(|v| v.get("auth").and_then(|a| a.get("healthToken")).and_then(|t| t.as_str()).map(str::to_string))
                .unwrap_or_default();
            health::receiver::spawn(health::receiver::DEFAULT_PORT, app.handle().clone(), token);

            // Windows 11：无边框窗默认直角，显式要求系统圆角，边缘才与卡片一致
            #[cfg(windows)]
            for label in ["metrics", "settings"] {
                if let Some(win) = app.get_webview_window(label) {
                    if let Ok(hwnd) = win.hwnd() {
                        use windows::Win32::Graphics::Dwm::{
                            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE,
                            DWM_WINDOW_CORNER_PREFERENCE,
                        };
                        let pref = DWM_WINDOW_CORNER_PREFERENCE(2); // DWMWCP_ROUND
                        let no_border: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
                        unsafe {
                            let h = windows::Win32::Foundation::HWND(hwnd.0 as _);
                            let _ = DwmSetWindowAttribute(
                                h,
                                DWMWA_WINDOW_CORNER_PREFERENCE,
                                &pref as *const _ as *const core::ffi::c_void,
                                core::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
                            );
                            // 去掉系统给无边框窗描的 1px 边框，免得边缘出现一道灰线
                            let _ = DwmSetWindowAttribute(
                                h,
                                windows::Win32::Graphics::Dwm::DWMWA_BORDER_COLOR,
                                &no_border as *const _ as *const core::ffi::c_void,
                                core::mem::size_of::<u32>() as u32,
                            );
                        }
                    }
                }
            }

            // 两个独立窗口：宠物浮窗 + 指标面板，首次启动给个像样的落点
            let handle = app.handle().clone();
            arrange_windows(&handle);

            // 面板这边：用户拖它的时候只更新方位（眼睛跟着转），不反过来拽宠物
            if let Some(metrics) = app.get_webview_window("metrics") {
                let app2 = handle.clone();
                metrics.on_window_event(move |event| {
                    if let WindowEvent::Moved(pos) = event {
                        let Some(st) = app2.try_state::<PairState>() else {
                            return;
                        };
                        *st.last_metrics.lock().unwrap() = Some((pos.x, pos.y));
                        if !st.arranging.load(Ordering::SeqCst) {
                            *st.last_drag_ms.lock().unwrap() = now_ms();
                        }
                        emit_gaze(&app2);
                    }
                });
            }

            // 宠物这边：宠物是主角，它走到哪，面板跟到哪
            if let Some(pet) = app.get_webview_window("pet") {
                let app2 = handle.clone();
                pet.on_window_event(move |event| {
                    if let WindowEvent::Moved(pos) = event {
                        let Some(st) = app2.try_state::<PairState>() else {
                            return;
                        };
                        let mut last = st.last_pet.lock().unwrap();
                        let prev = last.replace((pos.x, pos.y));
                        let arranging = st.arranging.load(Ordering::SeqCst);
                        drop(last);

                        if !arranging {
                            if let Some((px, py)) = prev {
                                let (dx, dy) = (pos.x - px, pos.y - py);
                                if dx != 0 || dy != 0 {
                                    if let Some(panel) = app2.get_webview_window("metrics") {
                                        if let Ok(cp) = panel.outer_position() {
                                            let _ = panel.set_position(PhysicalPosition::new(
                                                cp.x + dx,
                                                cp.y + dy,
                                            ));
                                            clamp_into_screen(&panel);
                                        }
                                    }
                                }
                            }
                        }
                        emit_gaze(&app2);
                    }
                });
            }

            // 定时补一次方位；用户把面板拖远、撒手一段时间后，让它慢慢靠回来
            {
                let app3 = handle.clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    emit_gaze(&app3);
                    ease_panel_home(&app3);
                });
            }

            let open = MenuItem::with_id(app, "open", "打开面板", true, None::<&str>)?;
            let show = MenuItem::with_id(app, "show", "显示宠物", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "隐藏宠物", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &show, &hide, &quit])?;

            let mut builder = TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("SmartPets");

            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }

            builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        let _ = open_settings(app.clone());
                    }
                    "show" => {
                        if let Some(w) = app.get_webview_window("pet") {
                            let _ = w.show();
                        }
                    }
                    "hide" => {
                        if let Some(w) = app.get_webview_window("pet") {
                            let _ = w.hide();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("启动失败");
}
