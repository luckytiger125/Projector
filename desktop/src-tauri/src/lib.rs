//! Claude 工作台桌面壳子：窗口里直接加载中心服务的网页端，外加托盘和“服务端模式”。
//!
//! 服务端模式（只在台式机上打开）：开机自启，后台无窗口运行
//! `python server.py`，进程退出后自动重启。
//! 环境变量从项目文件夹里的 config.bat 的 set 行读取。

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::CapabilityBuilder,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, Url, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const AUTOSTART_ARG: &str = "--autostart";

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Config {
    server_url: String,
    /// 台式机的电脑名（自动发现回复里的 name）。保存的地址连不上时，靠它在局域网里找回换了 IP 的同一台台式机
    server_name: String,
    server_mode: bool,
    project_dir: String,
}

/// 服务端模式下守护的一个 Python 进程
struct Proc {
    label: &'static str,
    log_name: &'static str,
    args: &'static [&'static str],
    /// 启用后延迟多久再启动
    delay: Duration,
    child: Option<Child>,
    started_at: Instant,
    next_start: Instant,
    failures: u32,
    status: String,
}

impl Proc {
    fn new(label: &'static str, log_name: &'static str, args: &'static [&'static str], delay: Duration) -> Self {
        let now = Instant::now();
        Proc { label, log_name, args, delay, child: None, started_at: now, next_start: now + delay, failures: 0, status: String::new() }
    }
}

struct TrayItems {
    mode: CheckMenuItem<Wry>,
    status: Vec<MenuItem<Wry>>,
}

struct AppState {
    cfg: Mutex<Config>,
    /// 本地设置页的地址（启动时记下，之后从托盘回到设置页用）
    setup_url: Mutex<Option<Url>>,
    procs: Mutex<Vec<Proc>>,
    tray: Mutex<Option<TrayItems>>,
    quitting: AtomicBool,
    cap_seq: AtomicU32,
}

// ---------- 配置 ----------

fn config_path(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().expect("找不到配置目录").join("config.json")
}

fn log_dir(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_log_dir().expect("找不到日志目录");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn load_config(app: &AppHandle) -> Config {
    fs::read_to_string(config_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn store_config(app: &AppHandle, cfg: &Config) -> Result<(), String> {
    let path = config_path(app);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&path, serde_json::to_string_pretty(cfg).unwrap()).map_err(|e| format!("保存配置失败：{e}"))
}

/// 读取 config.bat 里的 `set "K=V"` / `set K=V` 行，支持 %VAR% 展开
fn read_config_bat(path: &Path) -> HashMap<String, String> {
    let mut vars = HashMap::new();
    let Ok(bytes) = fs::read(path) else { return vars };
    let text = String::from_utf8_lossy(&bytes);
    for line in text.lines() {
        let line = line.trim().trim_start_matches('\u{feff}').trim_start_matches('@');
        if line.len() < 4 || !line[..4].eq_ignore_ascii_case("set ") {
            continue;
        }
        let mut rest = line[4..].trim();
        if rest.starts_with('/') {
            continue; // set /a、set /p 不处理
        }
        if let Some(inner) = rest.strip_prefix('"') {
            rest = match inner.rfind('"') {
                Some(end) => &inner[..end],
                None => inner,
            };
        }
        let Some((key, value)) = rest.split_once('=') else { continue };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        let value = expand_vars(value, &vars);
        vars.insert(key.to_string(), value);
    }
    vars
}

fn expand_vars(value: &str, vars: &HashMap<String, String>) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                let found = vars
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(name))
                    .map(|(_, v)| v.clone())
                    .or_else(|| std::env::var(name).ok());
                match found {
                    Some(v) => out.push_str(&v),
                    None => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

fn check_project_dir(dir: &str) -> Result<(), String> {
    if dir.is_empty() {
        return Err("请填写项目文件夹（server.py 所在的文件夹）".into());
    }
    let dir = Path::new(dir);
    if !dir.join("server.py").is_file() {
        return Err("这个文件夹里没有 server.py".into());
    }
    if !dir.join("config.bat").is_file() {
        return Err("没找到 config.bat，请先在这个文件夹里运行 install.bat".into());
    }
    Ok(())
}

// ---------- 进程守护 ----------

fn find_python(dir: &Path, env: &HashMap<String, String>) -> PathBuf {
    if let Some(p) = env.get("PYTHON") {
        return PathBuf::from(p);
    }
    for venv in [".venv", "venv"] {
        let p = if cfg!(windows) { dir.join(venv).join("Scripts").join("python.exe") } else { dir.join(venv).join("bin").join("python") };
        if p.is_file() {
            return p;
        }
    }
    PathBuf::from(if cfg!(windows) { "python" } else { "python3" })
}

fn open_log(app: &AppHandle, name: &str) -> std::io::Result<File> {
    let path = log_dir(app).join(name);
    // 日志超过 5 MB 就从头写
    let too_big = fs::metadata(&path).map(|m| m.len() > 5 * 1024 * 1024).unwrap_or(false);
    OpenOptions::new().create(true).append(!too_big).write(true).truncate(too_big).open(path)
}

fn spawn_proc(app: &AppHandle, cfg: &Config, p: &Proc) -> std::io::Result<Child> {
    let dir = PathBuf::from(&cfg.project_dir);
    let env = read_config_bat(&dir.join("config.bat"));
    let python = find_python(&dir, &env);
    let log = open_log(app, p.log_name)?;
    let mut cmd = Command::new(python);
    cmd.arg("-u")
        .args(p.args)
        .current_dir(&dir)
        .envs(&env)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()
}

/// 结束进程及其子进程
fn kill_tree(mut child: Child) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn stop_all(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    for p in state.procs.lock().unwrap().iter_mut() {
        if let Some(c) = p.child.take() {
            kill_tree(c);
        }
    }
}

fn supervise(app: AppHandle) {
    loop {
        let state = app.state::<AppState>();
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let cfg = state.cfg.lock().unwrap().clone();
        let mut changed = Vec::new();
        {
            let mut procs = state.procs.lock().unwrap();
            let now = Instant::now();
            for (i, p) in procs.iter_mut().enumerate() {
                let status = if !cfg.server_mode {
                    if let Some(c) = p.child.take() {
                        kill_tree(c);
                    }
                    p.failures = 0;
                    p.next_start = now + p.delay;
                    format!("{}：未启用", p.label)
                } else {
                    if let Some(c) = p.child.as_mut() {
                        if let Ok(Some(code)) = c.try_wait() {
                            p.child = None;
                            // 运行超过一分钟才退出的，不算连续崩溃
                            if p.started_at.elapsed() > Duration::from_secs(60) {
                                p.failures = 0;
                            }
                            p.failures += 1;
                            let wait = Duration::from_secs((1u64 << p.failures.min(6)).min(60));
                            p.next_start = now + wait;
                            eprintln!("[{}] 进程退出（{code}），{} 秒后重启", p.label, wait.as_secs());
                        }
                    }
                    if p.child.is_none() && now >= p.next_start {
                        match spawn_proc(&app, &cfg, p) {
                            Ok(c) => {
                                p.child = Some(c);
                                p.started_at = now;
                            }
                            Err(e) => {
                                eprintln!("[{}] 启动失败：{e}", p.label);
                                p.failures += 1;
                                p.next_start = now + Duration::from_secs(10);
                            }
                        }
                    }
                    if p.child.is_some() {
                        format!("{}：● 运行中", p.label)
                    } else if p.failures > 0 {
                        let secs = p.next_start.saturating_duration_since(now).as_secs();
                        format!("{}：已停止，{secs} 秒后重启", p.label)
                    } else {
                        format!("{}：启动中…", p.label)
                    }
                };
                if status != p.status {
                    p.status = status.clone();
                    changed.push((i, status));
                }
            }
        }
        if let Some(tray) = state.tray.lock().unwrap().as_ref() {
            for (i, text) in changed {
                let _ = tray.status[i].set_text(text);
            }
        }
        thread::sleep(Duration::from_secs(1));
    }
}

// ---------- 窗口 ----------

/// 自绘顶栏（titlebar.js）要用到的窗口操作；设置页的同一批权限写在 capabilities/default.json 里
const TITLEBAR_PERMS: [&str; 6] = [
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-close",
    "core:window:allow-start-dragging",
    "core:window:allow-is-maximized",
    "core:window:allow-request-user-attention", // 任务做完、要确认时让任务栏图标闪一下
];

/// 允许服务器网页调用通知插件和本软件的命令（网页的地址是用户填的，只能在运行时加）
fn allow_remote(app: &AppHandle, url: &Url) {
    let state = app.state::<AppState>();
    let n = state.cap_seq.fetch_add(1, Ordering::SeqCst);
    let pattern = format!("{}/*", url.origin().ascii_serialization());
    let cap = CapabilityBuilder::new(format!("server-page-{n}"))
        .remote(pattern)
        .window("main")
        .permission("notification:default")
        .permission("allow-open-remote-file")
        .permission("allow-upload-local-folder")
        .permission("allow-local-link-path")
        .permission("allow-sync-back")
        .permission("allow-save-remote-file");
    let cap = TITLEBAR_PERMS.iter().fold(cap, |c, p| c.permission(*p));
    if let Err(e) = app.add_capability(cap) {
        eprintln!("添加网页权限失败：{e}");
    }
}

fn wait_for_port(url: &Url, timeout: Duration) {
    let Some(host) = url.host_str() else { return };
    let port = url.port_or_known_default().unwrap_or(80);
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(addrs) = (host, port).to_socket_addrs() {
            if addrs.into_iter().any(|a| TcpStream::connect_timeout(&a, Duration::from_millis(500)).is_ok()) {
                return;
            }
        }
        thread::sleep(Duration::from_millis(500));
    }
}

/// 窗口加载服务器网页；服务端模式下先等中心服务起来，否则先确认地址还能连上（连不上就按电脑名找回）
fn open_server(app: &AppHandle) {
    let cfg = app.state::<AppState>().cfg.lock().unwrap().clone();
    let Ok(url) = Url::parse(&cfg.server_url) else { return show_setup(app) };
    allow_remote(app, &url);
    let app = app.clone();
    thread::spawn(move || {
        let url = if cfg.server_mode {
            wait_for_port(&url, Duration::from_secs(30));
            url
        } else {
            locate_server(&app, &cfg, url)
        };
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.navigate(url);
        }
    });
}

/// 台式机换了 IP（换路由器、换 Wi-Fi、DHCP 分到新地址）时自动跟上：
/// - 保存的地址能连上：直接用；还不知道电脑名的（老版本保存的配置），顺手在局域网里问一下记下来。
/// - 连不上：在约 30 秒里反复广播查找（开机自启时网络可能还没好），找到**同名**的台式机就换成它的新地址、
///   保存并弹通知；中途原地址恢复了也直接用。只认同名，不会自己连到别的台式机。都没有就照旧打开原地址（显示连不上）。
fn locate_server(app: &AppHandle, cfg: &Config, url: Url) -> Url {
    if reachable(&url, Duration::from_millis(1500)) {
        if cfg.server_name.is_empty() {
            if let Some(found) = discover(Duration::from_millis(1800)).into_iter().find(|f| same_server(&f.url, &url)) {
                update_server(app, None, &found.name);
            }
        }
        return url;
    }
    if cfg.server_name.is_empty() {
        wait_for_port(&url, Duration::from_secs(10));
        return url;
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        let found = discover(Duration::from_millis(1800));
        if let Some(new_url) = pick_by_name(&found, &cfg.server_name).and_then(|f| Url::parse(&f.url).ok()) {
            if same_server(new_url.as_str(), &url) {
                return url; // 原地址只是慢了一下
            }
            allow_remote(app, &new_url);
            update_server(app, Some(&new_url), &cfg.server_name);
            notify(app, "台式机换了地址", &format!("已自动改连 {}", origin(&new_url)));
            return new_url;
        }
        if reachable(&url, Duration::from_millis(1500)) {
            return url;
        }
        thread::sleep(Duration::from_secs(2));
    }
    url
}

/// 改配置里的服务器地址和/或电脑名并保存
fn update_server(app: &AppHandle, url: Option<&Url>, name: &str) {
    let state = app.state::<AppState>();
    let mut cfg = state.cfg.lock().unwrap();
    if let Some(u) = url {
        cfg.server_url = origin(u);
    }
    cfg.server_name = name.to_string();
    if let Err(e) = store_config(app, &cfg) {
        eprintln!("{e}");
    }
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// http://主机:端口（不带末尾斜杠），和设置页保存的格式一致
fn origin(url: &Url) -> String {
    url.origin().ascii_serialization()
}

/// 只连一次（每个解析出的地址各试一次），不重试
fn reachable(url: &Url, timeout: Duration) -> bool {
    let Some(host) = url.host_str() else { return false };
    let port = url.port_or_known_default().unwrap_or(80);
    (host, port).to_socket_addrs().map(|mut a| a.any(|a| TcpStream::connect_timeout(&a, timeout).is_ok())).unwrap_or(false)
}

/// 自动发现找到的地址（总是 http://IP:端口）和保存的地址是不是同一个服务：端口相同，主机相同或主机名解析到这个 IP
fn same_server(found: &str, saved: &Url) -> bool {
    let Ok(f) = Url::parse(found) else { return false };
    if f.port_or_known_default() != saved.port_or_known_default() {
        return false;
    }
    let (Some(fh), Some(sh)) = (f.host_str(), saved.host_str()) else { return false };
    if fh.eq_ignore_ascii_case(sh) {
        return true;
    }
    let port = saved.port_or_known_default().unwrap_or(80);
    (sh, port).to_socket_addrs().map(|mut a| a.any(|a| a.ip().to_string() == fh)).unwrap_or(false)
}

/// 按电脑名挑（不分大小写）；同名的有好几个时（一台电脑多块网卡都回了）取第一个，也就是最先回复的
fn pick_by_name<'a>(found: &'a [FoundServer], name: &str) -> Option<&'a FoundServer> {
    found.iter().find(|f| f.name.eq_ignore_ascii_case(name) && !f.url.contains("localhost"))
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn toggle_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_window(app);
        }
    }
}

fn show_setup(app: &AppHandle) {
    let url = app.state::<AppState>().setup_url.lock().unwrap().clone();
    if let (Some(w), Some(url)) = (app.get_webview_window("main"), url) {
        let _ = w.navigate(url);
    }
    show_window(app);
}

/// 打开或关闭服务端模式：开机自启 + 托盘勾选状态；进程由 supervise 线程跟着配置启停
fn apply_server_mode(app: &AppHandle, on: bool) {
    let autolaunch = app.autolaunch();
    let result = if on { autolaunch.enable() } else { autolaunch.disable() };
    if let Err(e) = result {
        eprintln!("设置开机自启失败：{e}");
    }
    if let Some(tray) = app.state::<AppState>().tray.lock().unwrap().as_ref() {
        let _ = tray.mode.set_checked(on);
    }
}


// ---------- 网页调用：用本机程序打开台式机上的文件 ----------

/// 直接打开会运行程序的类型，不帮着打开
const RISKY_EXT: &[&str] = &[
    "exe", "msi", "bat", "cmd", "com", "ps1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "scr", "pif",
    "lnk", "reg", "cpl", "jar", "msc", "appx", "msix", "url",
];

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c }).collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() { "file".into() } else { cleaned }
}

/// 从中心服务下载一份副本到临时文件夹，再用系统默认程序打开。返回副本路径。
#[tauri::command]
async fn open_remote_file(app: AppHandle, path: String, token: String) -> Result<String, String> {
    let server = app.state::<AppState>().cfg.lock().unwrap().server_url.clone();
    if server.is_empty() {
        return Err("还没设置服务器地址".into());
    }
    let name = safe_file_name(path.rsplit(['/', '\\']).next().unwrap_or("file"));
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if RISKY_EXT.contains(&ext.as_str()) {
        return Err(format!(".{ext} 文件打开后会直接运行程序，为了安全不在这里打开。需要的话请到台式机上运行。"));
    }
    let url = format!(
        "{}/api/files/raw?path={}&download=1",
        server.trim_end_matches('/'),
        urlencoding::encode(&path)
    );
    tauri::async_runtime::spawn_blocking(move || {
        // 每次放进单独的子文件夹：同名文件可能还开着（Word 会锁住文件）
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let dir = std::env::temp_dir().join("Projector").join(stamp.to_string());
        fs::create_dir_all(&dir).map_err(|e| format!("建临时文件夹失败：{e}"))?;
        let dest = dir.join(&name);
        let resp = ureq::get(&url)
            .set("Authorization", &format!("Bearer {token}"))
            .call()
            .map_err(|e| match e {
                ureq::Error::Status(401, _) => "访问密码不对".to_string(),
                ureq::Error::Status(code, _) => format!("服务器返回错误 {code}"),
                other => format!("连不上服务器：{other}"),
            })?;
        let mut file = File::create(&dest).map_err(|e| format!("保存失败：{e}"))?;
        std::io::copy(&mut resp.into_reader(), &mut file).map_err(|e| format!("下载中断：{e}"))?;
        drop(file);
        open::that_detached(&dest).map_err(|e| format!("没有能打开 .{ext} 文件的程序：{e}"))?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}


/// 下载台式机上的文件：弹出“另存为”让用户选本机位置（默认文件名用原名，起始位置是“下载”文件夹）。
/// 取消时返回 None；成功返回保存的完整路径。先写临时文件再改名，下载中断不会留下半截文件。
#[tauri::command]
async fn save_remote_file(app: AppHandle, path: String, token: String, name: Option<String>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let server = app.state::<AppState>().cfg.lock().unwrap().server_url.clone();
    if server.is_empty() {
        return Err("还没设置服务器地址".into());
    }
    let default_name = safe_file_name(&name.unwrap_or_else(|| path.rsplit(['/', '\\']).next().unwrap_or("file").to_string()));
    let url = format!("{}/api/files/raw?path={}&download=1", server.trim_end_matches('/'), urlencoding::encode(&path));
    tauri::async_runtime::spawn_blocking(move || {
        let mut dlg = app.dialog().file().set_title("保存到本机").set_file_name(&default_name);
        if let Ok(dir) = app.path().download_dir() {
            dlg = dlg.set_directory(dir);
        }
        if let Some((_, ext)) = default_name.rsplit_once('.') {
            if !ext.is_empty() && ext.len() <= 8 {
                dlg = dlg.add_filter(format!(".{ext} 文件"), &[ext]).add_filter("所有文件", &["*"]);
            }
        }
        let Some(picked) = dlg.blocking_save_file() else {
            return Ok(None);
        };
        let dest = picked.into_path().map_err(|e| e.to_string())?;
        let resp = ureq::get(&url).set("Authorization", &format!("Bearer {token}")).call().map_err(http_err)?;
        let tmp = dest.with_extension("projector-tmp");
        let mut f = File::create(&tmp).map_err(|e| format!("保存失败（文件是不是正被打开？）：{e}"))?;
        if let Err(e) = std::io::copy(&mut resp.into_reader(), &mut f) {
            drop(f);
            let _ = fs::remove_file(&tmp);
            return Err(format!("下载中断：{e}"));
        }
        drop(f);
        let _ = fs::remove_file(&dest); // Windows 上 rename 不能覆盖已有文件（用户在对话框里已确认替换）
        fs::rename(&tmp, &dest).map_err(|e| format!("保存失败（文件是不是正被打开？）：{e}"))?;
        Ok(Some(dest.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}


// ---------- 网页调用：本机文件夹上传到台式机工作区，处理完同步回来 ----------

const SKIP_DIRS: &[&str] = &[".git", "node_modules", "__pycache__", ".projector备份", "$RECYCLE.BIN", "System Volume Information"];
const MAX_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_UPLOAD_FILES: usize = 20_000;

fn links_path(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().expect("找不到配置目录").join("links.json")
}

/// 上传过的文件夹：link id → 本机路径。只存在本机，同步时只往自己选过的文件夹里写。
fn load_links(app: &AppHandle) -> HashMap<String, String> {
    fs::read_to_string(links_path(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_links(app: &AppHandle, links: &HashMap<String, String>) {
    let path = links_path(app);
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = fs::write(path, serde_json::to_string_pretty(links).unwrap_or_default());
}

fn server_base(app: &AppHandle) -> Result<String, String> {
    let s = app.state::<AppState>().cfg.lock().unwrap().server_url.clone();
    if s.is_empty() {
        return Err("还没设置服务器地址".into());
    }
    Ok(s.trim_end_matches('/').to_string())
}

fn http_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => "登录已失效，请重新登录".into(),
        ureq::Error::Status(code, r) => {
            let detail = r.into_json::<serde_json::Value>().ok().and_then(|v| v["detail"].as_str().map(String::from));
            format!("服务器返回错误 {code}：{}", detail.unwrap_or_default())
        }
        other => format!("连不上服务器：{other}"),
    }
}

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(PathBuf, String, u64)>, total: &mut u64) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("读不了文件夹 {}：{e}", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            if !SKIP_DIRS.contains(&name.as_str()) {
                collect_files(root, &path, out, total)?;
            }
        } else if meta.is_file() {
            *total += meta.len();
            if *total > MAX_UPLOAD_BYTES || out.len() >= MAX_UPLOAD_FILES {
                return Err("文件夹太大了（最多 2 GB、2 万个文件），请选一个小一点的文件夹".into());
            }
            let rel = path.strip_prefix(root).unwrap_or(&path).components()
                .map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/");
            out.push((path, rel, meta.len()));
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct UploadResult {
    link_id: String,
    name: String,
    abs: String,
    files: usize,
    bytes: u64,
}

/// 让用户选一个本机文件夹，整个上传到这个会话的工作区。取消选择时返回 None。
#[tauri::command]
async fn upload_local_folder(app: AppHandle, session_id: String, token: String) -> Result<Option<UploadResult>, String> {
    use tauri_plugin_dialog::DialogExt;
    let base = server_base(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app.dialog().file().set_title("选择要交给 Claude 的文件夹").blocking_pick_folder() else {
            return Ok(None);
        };
        let root = picked.into_path().map_err(|e| e.to_string())?;
        let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "本机文件".into());
        let mut files = Vec::new();
        let mut total = 0u64;
        collect_files(&root, &root, &mut files, &mut total)?;
        if files.is_empty() {
            return Err("这个文件夹是空的".into());
        }
        let auth = format!("Bearer {token}");
        let link: serde_json::Value = ureq::post(&format!("{base}/api/sessions/{session_id}/links"))
            .set("Authorization", &auth)
            .send_json(serde_json::json!({ "name": name }))
            .map_err(http_err)?
            .into_json()
            .map_err(|e| e.to_string())?;
        let link_id = link["id"].as_str().unwrap_or_default().to_string();
        for (path, rel, _) in &files {
            let f = File::open(path).map_err(|e| format!("打不开 {rel}：{e}"))?;
            ureq::put(&format!("{base}/api/sessions/{session_id}/links/{link_id}/file?path={}", urlencoding::encode(rel)))
                .set("Authorization", &auth)
                .send(f)
                .map_err(|e| format!("上传 {rel} 失败：{}", http_err(e)))?;
        }
        ureq::post(&format!("{base}/api/sessions/{session_id}/links/{link_id}/snapshot"))
            .set("Authorization", &auth)
            .call()
            .map_err(http_err)?;
        let mut links = load_links(&app);
        links.insert(link_id.clone(), root.to_string_lossy().to_string());
        save_links(&app, &links);
        Ok(Some(UploadResult {
            link_id,
            name: link["name"].as_str().unwrap_or(&name).to_string(),
            abs: link["abs"].as_str().unwrap_or_default().to_string(),
            files: files.len(),
            bytes: total,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 这个上传的文件夹在本机的位置（不是在这台电脑上添加的就返回 None）
#[tauri::command]
fn local_link_path(app: AppHandle, link_id: String) -> Option<String> {
    load_links(&app).get(&link_id).cloned().filter(|p| Path::new(p).is_dir())
}

#[derive(Serialize)]
struct SyncResult {
    written: usize,
    backups: usize,
}

/// 把 Claude 在工作区里新增、修改的文件写回本机原文件夹；被覆盖的文件先备份到 .projector备份/时间/ 下。
#[tauri::command]
async fn sync_back(app: AppHandle, session_id: String, link_id: String, token: String) -> Result<SyncResult, String> {
    let base = server_base(&app)?;
    let root = PathBuf::from(load_links(&app).get(&link_id).cloned().ok_or("这个文件夹不是在这台电脑上添加的")?);
    if !root.is_dir() {
        return Err(format!("本机文件夹不在了：{}", root.display()));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let auth = format!("Bearer {token}");
        let changes: serde_json::Value = ureq::get(&format!("{base}/api/sessions/{session_id}/links/{link_id}/changes"))
            .set("Authorization", &auth)
            .call()
            .map_err(http_err)?
            .into_json()
            .map_err(|e| e.to_string())?;
        let stamp = {
            let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            format!("{secs}")
        };
        let (mut written, mut backups) = (0, 0);
        let items = changes["added"].as_array().into_iter().flatten().chain(changes["modified"].as_array().into_iter().flatten());
        for it in items {
            let rel = it["rel"].as_str().unwrap_or_default();
            let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty() && *p != ".").collect();
            if parts.is_empty() || parts.iter().any(|p| *p == ".." || p.contains(':') || p.contains('\\')) {
                continue; // 不往选定文件夹外面写
            }
            let target = parts.iter().fold(root.clone(), |acc, p| acc.join(p));
            if target.exists() {
                let backup = parts.iter().fold(root.join(".projector备份").join(&stamp), |acc, p| acc.join(p));
                if let Some(dir) = backup.parent() {
                    fs::create_dir_all(dir).map_err(|e| format!("备份失败：{e}"))?;
                }
                fs::copy(&target, &backup).map_err(|e| format!("备份 {rel} 失败：{e}"))?;
                backups += 1;
            }
            let url = format!("{base}/api/files/raw?path={}&download=1", urlencoding::encode(it["path"].as_str().unwrap_or_default()));
            let resp = ureq::get(&url).set("Authorization", &auth).call().map_err(http_err)?;
            if let Some(dir) = target.parent() {
                fs::create_dir_all(dir).map_err(|e| format!("建文件夹失败：{e}"))?;
            }
            let tmp = target.with_extension("projector-tmp");
            let mut f = File::create(&tmp).map_err(|e| format!("写 {rel} 失败（文件是不是正被打开？）：{e}"))?;
            std::io::copy(&mut resp.into_reader(), &mut f).map_err(|e| format!("下载 {rel} 中断：{e}"))?;
            drop(f);
            fs::rename(&tmp, &target).map_err(|e| format!("写 {rel} 失败（文件是不是正被打开？）：{e}"))?;
            written += 1;
        }
        ureq::post(&format!("{base}/api/sessions/{session_id}/links/{link_id}/snapshot"))
            .set("Authorization", &auth)
            .call()
            .map_err(http_err)?;
        Ok(SyncResult { written, backups })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- 设置页：局域网里自动查找中心服务 ----------

#[derive(Clone, Serialize)]
struct FoundServer {
    name: String,
    url: String,
    version: String,
}

#[tauri::command]
async fn discover_servers() -> Result<Vec<FoundServer>, String> {
    tauri::async_runtime::spawn_blocking(|| discover(Duration::from_millis(1800)))
        .await
        .map_err(|e| e.to_string())
}

/// 广播询问局域网里的中心服务，等 window 这么久，收集回复
fn discover(window: Duration) -> Vec<FoundServer> {
    let mut found: Vec<FoundServer> = Vec::new();
    let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") else { return found };
    if sock.set_broadcast(true).is_err() || sock.set_read_timeout(Some(Duration::from_millis(250))).is_err() {
        return found;
    }
    let deadline = Instant::now() + window;
    let mut last_send = Instant::now() - Duration::from_secs(1);
    let mut buf = [0u8; 1024];
    while Instant::now() < deadline {
        if last_send.elapsed() > Duration::from_millis(600) {
            let _ = sock.send_to(b"PROJECTOR_DISCOVER", "255.255.255.255:8090");
            let _ = sock.send_to(b"PROJECTOR_DISCOVER", "127.0.0.1:8090");
            last_send = Instant::now();
        }
        let Ok((n, from)) = sock.recv_from(&mut buf) else { continue };
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf[..n]) else { continue };
        if v["app"] != "projector" {
            continue;
        }
        let port = v["port"].as_u64().unwrap_or(8080);
        let ip = from.ip();
        let host = if ip.is_loopback() { "localhost".to_string() } else { ip.to_string() };
        let url = format!("http://{host}:{port}");
        let name = v["name"].as_str().unwrap_or("台式机").to_string();
        // 本机既收到广播又收到 127.0.0.1 的回复时，只留 localhost
        if found.iter().any(|f| f.url == url || (f.name == name && (host == "localhost" || f.url.contains("localhost")))) {
            if host == "localhost" {
                if let Some(f) = found.iter_mut().find(|f| f.name == name) {
                    f.url = url;
                }
            }
            continue;
        }
        found.push(FoundServer { name, url, version: v["version"].as_str().unwrap_or_default().to_string() });
    }
    found
}

// ---------- 设置页调用的命令 ----------

#[tauri::command]
fn get_config(state: tauri::State<AppState>) -> Config {
    state.cfg.lock().unwrap().clone()
}

#[tauri::command]
fn save_config(app: AppHandle, state: tauri::State<AppState>, server_url: String, server_name: Option<String>, server_mode: bool, project_dir: String) -> Result<(), String> {
    let server_url = server_url.trim().trim_end_matches('/').to_string();
    let url = Url::parse(&server_url).map_err(|_| "服务器地址格式不对，应该像 http://192.168.1.10:8080".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("服务器地址要以 http:// 开头".into());
    }
    if server_mode {
        check_project_dir(&project_dir)?;
    }
    // 电脑名：从查找列表里点选的由设置页带过来；手填的地址没变就沿用，变了先清空，连上以后 locate_server 会自己问
    let server_name = match server_name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
        Some(n) => n,
        None => {
            let old = state.cfg.lock().unwrap().clone();
            if old.server_url == server_url { old.server_name } else { String::new() }
        }
    };
    let cfg = Config { server_url, server_name, server_mode, project_dir };
    store_config(&app, &cfg)?;
    *state.cfg.lock().unwrap() = cfg;
    apply_server_mode(&app, server_mode);
    open_server(&app);
    Ok(())
}

// ---------- 托盘 ----------

fn build_tray(app: &AppHandle, cfg: &Config) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "显示/隐藏窗口", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "重新加载", true, None::<&str>)?;
    let setup = MenuItem::with_id(app, "setup", "修改服务器地址…", true, None::<&str>)?;
    let mode = CheckMenuItem::with_id(app, "mode", "服务端模式（开机自启中心服务）", true, cfg.server_mode, None::<&str>)?;
    let status: Vec<MenuItem<Wry>> = app.state::<AppState>().procs.lock().unwrap()
        .iter()
        .map(|p| MenuItem::new(app, format!("{}：未启用", p.label), false, None::<&str>))
        .collect::<tauri::Result<_>>()?;
    let logs = MenuItem::with_id(app, "logs", "打开日志文件夹", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&toggle, &reload, &setup, &PredefinedMenuItem::separator(app)?, &mode])?;
    for item in &status {
        menu.append(item)?;
    }
    menu.append_items(&[&logs, &PredefinedMenuItem::separator(app)?, &quit])?;

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Claude 工作台")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => toggle_window(app),
            "reload" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.eval("location.reload()");
                }
                show_window(app);
            }
            "setup" => show_setup(app),
            "mode" => {
                let state = app.state::<AppState>();
                let mut cfg = state.cfg.lock().unwrap().clone();
                if !cfg.server_mode && check_project_dir(&cfg.project_dir).is_err() {
                    // 还没填项目文件夹，去设置页填
                    apply_server_mode(app, false);
                    show_setup(app);
                    return;
                }
                cfg.server_mode = !cfg.server_mode;
                let _ = store_config(app, &cfg);
                let on = cfg.server_mode;
                *state.cfg.lock().unwrap() = cfg;
                apply_server_mode(app, on);
            }
            "logs" => {
                let dir = log_dir(app);
                let opener = if cfg!(windows) { "explorer" } else { "open" };
                let _ = Command::new(opener).arg(dir).spawn();
            }
            "quit" => {
                stop_all(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_window(tray.app_handle());
            }
        })
        .build(app)?;

    *app.state::<AppState>().tray.lock().unwrap() = Some(TrayItems { mode, status });
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_ARG])))
        // 每个页面加载时都注入自绘顶栏（脚本里自己判断：只在 Windows 上画）
        .plugin(tauri::plugin::Builder::<Wry>::new("titlebar").js_init_script(include_str!("titlebar.js").to_string()).build())
        .manage(AppState {
            cfg: Mutex::new(Config::default()),
            setup_url: Mutex::new(None),
            procs: Mutex::new(vec![
                Proc::new("中心服务", "server.log", &["server.py"], Duration::ZERO),
            ]),
            tray: Mutex::new(None),
            quitting: AtomicBool::new(false),
            cap_seq: AtomicU32::new(0),
        })
        .invoke_handler(tauri::generate_handler![get_config, save_config, open_remote_file, save_remote_file, upload_local_folder, local_link_path, sync_back, discover_servers])
        .setup(|app| {
            let handle = app.handle().clone();
            let cfg = load_config(&handle);
            *app.state::<AppState>().cfg.lock().unwrap() = cfg.clone();
            if let Some(w) = app.get_webview_window("main") {
                *app.state::<AppState>().setup_url.lock().unwrap() = w.url().ok();
                // Windows 上去掉系统标题栏，换成 titlebar.js 画的那条；窗口此时还没显示，不会闪
                #[cfg(windows)]
                let _ = w.set_decorations(false);
            }
            build_tray(&handle, &cfg)?;
            thread::spawn({
                let handle = handle.clone();
                move || supervise(handle)
            });

            let autostarted = std::env::args().any(|a| a == AUTOSTART_ARG);
            if !cfg.server_url.is_empty() {
                open_server(&handle);
            }
            // 开机自启时只在托盘里待着
            if !autostarted || cfg.server_url.is_empty() {
                show_window(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭窗口 = 最小化到托盘
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !window.app_handle().state::<AppState>().quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("启动失败")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_all(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(name: &str, url: &str) -> FoundServer {
        FoundServer { name: name.into(), url: url.into(), version: String::new() }
    }

    #[test]
    fn same_server_compares_host_and_port() {
        let saved = Url::parse("http://192.168.112.1:8080").unwrap();
        assert!(same_server("http://192.168.112.1:8080", &saved));
        assert!(!same_server("http://192.168.112.254:8080", &saved));
        assert!(!same_server("http://192.168.112.1:8081", &saved));
        assert!(!same_server("不是网址", &saved));
        // 保存的是主机名：解析到同一个 IP 也算
        let by_name = Url::parse("http://localhost:8080").unwrap();
        assert!(same_server("http://127.0.0.1:8080", &by_name));
    }

    #[test]
    fn pick_by_name_only_matches_same_machine() {
        let found = vec![f("OTHER-PC", "http://192.168.112.9:8080"), f("DESKTOP-A1", "http://192.168.112.254:8080")];
        assert_eq!(pick_by_name(&found, "desktop-a1").map(|x| x.url.as_str()), Some("http://192.168.112.254:8080"));
        assert!(pick_by_name(&found, "DESKTOP-B2").is_none());
        assert!(pick_by_name(&[f("DESKTOP-A1", "http://localhost:8080")], "DESKTOP-A1").is_none());
    }

    #[test]
    fn old_config_without_name_still_loads() {
        let cfg: Config = serde_json::from_str(r#"{"server_url":"http://192.168.112.1:8080","server_mode":false,"project_dir":""}"#).unwrap();
        assert_eq!(cfg.server_url, "http://192.168.112.1:8080");
        assert!(cfg.server_name.is_empty());
    }

    #[test]
    fn origin_has_no_trailing_slash() {
        assert_eq!(origin(&Url::parse("http://192.168.112.254:8080/").unwrap()), "http://192.168.112.254:8080");
    }
}
