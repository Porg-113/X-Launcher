#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::{Value, json};
use std::{collections::HashMap, io::{BufRead, BufReader, Write}, path::PathBuf, process::{Child, ChildStdin, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}, time::Duration};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;

type Reply = Result<Value, String>;
#[derive(Default)]
struct Backend {
    writer: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
    next: AtomicU64,
    failure: Mutex<Option<String>>,
}
impl Backend {
    fn send(&self, message: &Value) -> Result<(), String> {
        let mut writer = self.writer.lock().map_err(|e| e.to_string())?;
        let writer = writer.as_mut().ok_or("Backend is starting")?;
        serde_json::to_writer(&mut *writer, message).map_err(|e| e.to_string())?;
        writer.write_all(b"\n").and_then(|_| writer.flush()).map_err(|e| e.to_string())
    }
    async fn request(&self, channel: String, args: Vec<Value>) -> Reply {
        for _ in 0..6000 {
            if self.writer.lock().unwrap().is_some() { break; }
            if let Some(error) = self.failure.lock().unwrap().clone() { return Err(error); }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, sender);
        if let Err(error) = self.send(&json!({"type":"invoke","id":id,"channel":channel,"args":args})) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        receiver.await.map_err(|_| "Backend disconnected".to_owned())?
    }
    fn fail(&self, error: String) {
        *self.failure.lock().unwrap() = Some(error.clone());
        self.writer.lock().unwrap().take();
        for (_, sender) in self.pending.lock().unwrap().drain() { let _ = sender.send(Err(error.clone())); }
    }
    fn start(self: Arc<Self>, app: tauri::AppHandle) -> Result<(), String> {
        let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
        let packaged = std::env::var_os("X_LAUNCHER_NODE").is_none()
            && resources.join("runtime/src/desktop/service.js").is_file()
            && resources.join("runtime/assets/required-mods/x-client-performance/catalog.json").is_file()
            && resources.join("runtime/node_modules/prismarine-auth/package.json").is_file();
        let root = if packaged { resources.join("runtime") } else {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_owned()
        };
        let node = if packaged { root.join("node.exe") } else {
            std::env::var_os("X_LAUNCHER_NODE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("node"))
        };
        let log_directory = app.path().app_log_dir().map_err(|e|e.to_string())?;
        std::fs::create_dir_all(&log_directory).map_err(|e|e.to_string())?;
        let log = std::fs::OpenOptions::new().create(true).append(true).open(log_directory.join("desktop-backend.log")).map_err(|e|e.to_string())?;
        let mut command = Command::new(node);
        // Node's entry-point resolver cannot consume WebView2's \\?\ paths.
        command.arg("src/desktop/service.js").current_dir(&root)
            .env("X_LAUNCHER_TAURI", "1").env("X_LAUNCHER_DESKTOP_EXE", std::env::current_exe().map_err(|e| e.to_string())?)
            .env("X_LAUNCHER_PACKAGED", if packaged {"1"} else {"0"})
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::from(log));
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        let mut child = command.spawn().map_err(|e| format!("Cannot start launcher backend: {e}"))?;
        *self.writer.lock().unwrap() = child.stdin.take();
        let stdout = child.stdout.take().ok_or("Missing backend output")?;
        *self.child.lock().unwrap() = Some(child);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
                match message["type"].as_str() {
                    Some("reply") => {
                        if let Some(sender) = message["id"].as_u64().and_then(|id| self.pending.lock().unwrap().remove(&id)) {
                            let _ = sender.send(if let Some(error) = message["error"].as_str() {Err(error.into())} else {Ok(message["result"].clone())});
                        }
                    }
                    Some("event") => { let _ = app.emit("backend-event", &message); }
                    Some("host") => {
                        let (app, backend) = (app.clone(), self.clone());
                        tauri::async_runtime::spawn(async move {
                            let id = message["id"].clone();
                            let reply = host(app, backend.clone(), message).await;
                            let _ = backend.send(&match reply { Ok(result) => json!({"type":"host-reply","id":id,"result":result}), Err(error) => json!({"type":"host-reply","id":id,"error":error}) });
                        });
                    }
                    _ => {}
                }
            }
            self.fail("Launcher backend stopped. See the launcher logs.".into());
            let _ = app.emit("backend-event", json!({"channel":"backend-error","args":["Launcher backend stopped"]}));
        });
        Ok(())
    }
}

async fn host(app: tauri::AppHandle, backend: Arc<Backend>, message: Value) -> Reply {
    let args = message["args"].as_array().cloned().unwrap_or_default();
    let arg = |index: usize| args.get(index).cloned().unwrap_or(Value::Null);
    let text = |index: usize| args.get(index).and_then(Value::as_str).unwrap_or("").to_owned();
    match message["method"].as_str().unwrap_or("") {
        "app.quit" => { app.exit(0); Ok(Value::Null) }
        "power.set" => {
            let active = arg(0).as_bool().unwrap_or(false);
            app.run_on_main_thread(move || {
                #[cfg(windows)] unsafe {
                    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
                    SetThreadExecutionState(ES_CONTINUOUS | if active { ES_SYSTEM_REQUIRED } else { 0 });
                }
                #[cfg(not(windows))] let _ = active;
            }).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "shell.openExternal" => { app.opener().open_url(text(0), None::<&str>).map_err(|e|e.to_string())?; Ok(json!("")) }
        "shell.openPath" => { app.opener().open_path(text(0), None::<&str>).map_err(|e|e.to_string())?; Ok(json!("")) }
        "dialog.open" => {
            let options = arg(0);
            tauri::async_runtime::spawn_blocking(move || {
                let mut dialog = app.dialog().file();
                if let Some(title) = options["title"].as_str() { dialog = dialog.set_title(title); }
                if let Some(directory) = options["defaultPath"].as_str() { dialog = dialog.set_directory(directory); }
                if let Some(filters) = options["filters"].as_array() {
                    for filter in filters {
                        let extensions: Vec<_> = filter["extensions"].as_array().map(|items| items.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                        dialog = dialog.add_filter(filter["name"].as_str().unwrap_or("Files"), &extensions);
                    }
                }
                let properties = options["properties"].as_array().cloned().unwrap_or_default();
                let files = if properties.contains(&json!("openDirectory")) { dialog.blocking_pick_folder().map(|p|vec![p]) }
                    else if properties.contains(&json!("multiSelections")) { dialog.blocking_pick_files() }
                    else { dialog.blocking_pick_file().map(|p|vec![p]) };
                let paths: Vec<_> = files.unwrap_or_default().into_iter().map(|p|p.to_string()).collect();
                Ok(json!({"canceled":paths.is_empty(),"filePaths":paths}))
            }).await.map_err(|e|e.to_string())?
        }
        "dialog.message" => {
            let options = arg(0);
            tauri::async_runtime::spawn_blocking(move || {
                use tauri_plugin_dialog::MessageDialogButtons;
                let buttons = options["buttons"].as_array().cloned().unwrap_or_default();
                let first = buttons.first().and_then(Value::as_str).unwrap_or("OK");
                let second = buttons.get(1).and_then(Value::as_str).unwrap_or("Cancel");
                let accepted = app.dialog().message(options["message"].as_str().unwrap_or(""))
                    .title(options["title"].as_str().unwrap_or("X Launcher"))
                    .buttons(MessageDialogButtons::OkCancelCustom(first.into(), second.into())).blocking_show();
                Ok(json!({"response":if accepted {0} else {1}}))
            }).await.map_err(|e|e.to_string())?
        }
        "window.create" => {
            let id = arg(0).as_u64().unwrap_or(2);
            let options = arg(1);
            let url = text(2).parse::<tauri::Url>().map_err(|e|e.to_string())?;
            if url.scheme() != "https" { return Err("Login windows require HTTPS".into()); }
            let backend_nav = backend.clone();
            let backend_close = backend.clone();
            let (tx, rx) = oneshot::channel();
            let app_clone = app.clone();
            app.run_on_main_thread(move || {
                let result = tauri::WebviewWindowBuilder::new(&app_clone, format!("login-{id}"), tauri::WebviewUrl::External(url))
                    .title(options["title"].as_str().unwrap_or("Microsoft / Xbox Login"))
                    .inner_size(options["width"].as_f64().unwrap_or(520.0), options["height"].as_f64().unwrap_or(720.0))
                    .on_navigation(move |url| {
                        let redirect = url.host_str() == Some("login.live.com") && url.path() == "/oauth20_desktop.srf";
                        let _ = backend_nav.send(&json!({"type":"window-event","windowId":id,"event":"will-navigate","url":url.as_str()}));
                        !redirect
                    }).build().map(|window| {
                        window.on_window_event(move |event| {
                            if let tauri::WindowEvent::Destroyed = event {
                                let _ = backend_close.send(&json!({"type":"window-event","windowId":id,"event":"closed"}));
                            }
                        });
                        Value::Null
                    }).map_err(|e|e.to_string());
                let _ = tx.send(result);
            }).map_err(|e|e.to_string())?;
            rx.await.map_err(|e|e.to_string())?
        }
        "window.action" => {
            let id = arg(0).as_u64().unwrap_or(1);
            let label = if id == 1 {"main".to_owned()} else {format!("login-{id}")};
            let window = app.get_webview_window(&label).ok_or("Window not found")?;
            match text(1).as_str() {
                "show" if std::env::var_os("X_LAUNCHER_DESKTOP_PROBE").is_some() => Ok(()),
                "show" => window.show(), "hide" => window.hide(), "focus" => window.set_focus(),
                "minimize" => window.minimize(), "maximize" => window.maximize(), "restore" => window.unminimize(), "unmaximize" => window.unmaximize(),
                "close" | "destroy" => window.destroy(), "center" => window.center(),
                _ => Ok(())
            }.map_err(|e|e.to_string())?;
            Ok(Value::Null)
        }
        _ => Err(format!("Unknown native operation: {}", message["method"]))
    }
}

#[tauri::command]
async fn launcher_invoke(window: tauri::WebviewWindow, backend: tauri::State<'_, Arc<Backend>>, channel: String, args: Vec<Value>) -> Reply {
    if window.label() != "main" { return Err("Only the launcher UI may call its backend".into()); }
    if channel == "get-global-cursor-position" {
        let cursor = window.cursor_position().map_err(|e|e.to_string())?;
        let origin = window.inner_position().map_err(|e|e.to_string())?;
        let size = window.inner_size().map_err(|e|e.to_string())?;
        let scale = window.scale_factor().map_err(|e|e.to_string())?;
        return Ok(json!({"success":true,"screenX":cursor.x/scale,"screenY":cursor.y/scale,
            "clientX":(cursor.x-origin.x as f64)/scale,"clientY":(cursor.y-origin.y as f64)/scale,
            "windowBounds":{"x":origin.x as f64/scale,"y":origin.y as f64/scale,"width":size.width as f64/scale,"height":size.height as f64/scale}}));
    }
    if channel == "desktop-choose-files" {
        return host(window.app_handle().clone(), backend.inner().clone(), json!({"method":"dialog.open","args":args})).await;
    }
    backend.request(channel, args).await
}

fn main() {
    let backend = Arc::new(Backend::default());
    let backend_setup = backend.clone();
    let backend_exit = backend.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| { if let Some(window) = app.get_webview_window("main") {let _ = window.unminimize();let _ = window.show();let _ = window.set_focus();} }))
        .plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_opener::init())
        .manage(backend)
        .invoke_handler(tauri::generate_handler![launcher_invoke])
        .setup(move |app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || { if let Err(error) = backend_setup.clone().start(handle.clone()) {
                backend_setup.fail(error.clone());
                if let Some(window) = handle.get_webview_window("main") { let _ = window.show(); }
                let _ = handle.emit("backend-event", json!({"channel":"backend-error","args":[error]}));
            }});
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)) {
                    let backend = window.state::<Arc<Backend>>().inner().clone();
                    let _ = backend.send(&json!({"type":"window-event","windowId":1,"event":"state",
                        "maximized":window.is_maximized().unwrap_or(false),"minimized":window.is_minimized().unwrap_or(false)}));
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let backend = window.state::<Arc<Backend>>().inner().clone();
                    tauri::async_runtime::spawn(async move { let _ = backend.request("window-close".into(), vec![]).await; });
                }
            }
        })
        .build(tauri::generate_context!()).expect("Cannot build launcher window")
        .run(move |_, event| { if matches!(event, tauri::RunEvent::Exit) {
            if let Some(mut child) = backend_exit.child.lock().unwrap().take() { let _ = child.kill(); let _ = child.wait(); }
        }});
}
