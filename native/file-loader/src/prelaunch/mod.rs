use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::{
    env,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
#[cfg(windows)]
mod windows;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const VERSION: &str = env!("X_LAUNCHER_VERSION");
const REPOSITORY: &str = env!("X_LAUNCHER_REPOSITORY");
const MAX_ARCHIVE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_EXPANDED: u64 = 4 * MAX_ARCHIVE;
#[derive(Default)]
pub struct Progress {
    pub percent: u32,
    pub stage: String,
    pub done: bool,
}
type Shared = Arc<Mutex<Progress>>;
fn progress(state: &Shared, percent: u32, stage: &str) {
    let mut state = state.lock().unwrap();
    state.percent = percent;
    state.stage = stage.into();
}
pub fn show_error(message: &str) {
    #[cfg(windows)]
    windows::error(message);
    #[cfg(not(windows))]
    eprintln!("{message}");
}
#[derive(Debug, Clone)]
struct Release {
    version: String,
    sha512: String,
    size: u64,
}
fn valid_version(value: &str) -> bool {
    let parts: Vec<_> = value.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| {
            !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()) && p.parse::<u32>().is_ok()
        })
}
fn newer(candidate: &str, current: &str) -> bool {
    valid_version(candidate)
        && valid_version(current)
        && candidate
            .split('.')
            .map(|x| x.parse::<u32>().unwrap())
            .cmp(current.split('.').map(|x| x.parse::<u32>().unwrap()))
            .is_gt()
}
fn parse_release(bytes: &[u8]) -> Result<Release> {
    let value: Value = serde_json::from_slice(bytes)?;
    let version = value["version"].as_str().ok_or("Version fehlt")?.to_owned();
    let sha512 = value["sha512"]
        .as_str()
        .ok_or("Prüfsumme fehlt")?
        .to_owned();
    let size = value["size"].as_u64().ok_or("Dateigröße fehlt")?;
    if value["schema"] != 1
        || !valid_version(&version)
        || STANDARD.decode(&sha512)?.len() != 64
        || size == 0
        || size > MAX_ARCHIVE
    {
        return Err("Ungültige Update-Metadaten".into());
    }
    Ok(Release {
        version,
        sha512,
        size,
    })
}
fn client(timeout: Duration) -> Result<reqwest::blocking::Client> {
    Ok(reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_millis(500))
        .timeout(timeout)
        .user_agent("X-Launcher-Prelaunch")
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()?)
}
fn latest() -> Option<Release> {
    // Overall deadline includes DNS, TLS and GitHub's redirect chain.
    let mut response = client(Duration::from_millis(900))
        .ok()?
        .get(format!(
            "https://github.com/{REPOSITORY}/releases/latest/download/prelaunch.json"
        ))
        .send()
        .ok()?
        .error_for_status()
        .ok()?;
    let mut bytes = Vec::new();
    response
        .by_ref()
        .take(16_385)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 16_384 {
        return None;
    }
    parse_release(&bytes).ok()
}
fn atomic_json(path: &Path, value: &Value) -> Result<()> {
    let temp = path.with_extension("tmp");
    let mut file = File::create(&temp)?;
    file.write_all(serde_json::to_string(value)?.as_bytes())?;
    file.sync_all()?;
    drop(file);
    #[cfg(windows)]
    windows::replace(&temp, path)?;
    #[cfg(not(windows))]
    fs::rename(temp, path)?;
    Ok(())
}
fn active(root: &Path, state: &Path) -> (PathBuf, String) {
    if let Ok(bytes) = fs::read(state.join("active.json")) {
        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
            if let (Some(version), Some(directory)) =
                (value["version"].as_str(), value["directory"].as_str())
            {
                if valid_version(version)
                    && newer(version, VERSION)
                    && valid_directory(directory, version)
                {
                    let slot = state.join("versions").join(directory);
                    if slot.join("X Launcher App.exe").is_file()
                        && slot.join("resources/app.asar").is_file()
                    {
                        return (slot, version.into());
                    }
                }
            }
        }
    }
    (root.to_owned(), VERSION.into())
}
fn valid_directory(directory: &str, version: &str) -> bool {
    directory
        .strip_prefix(&format!("{version}-"))
        .is_some_and(|suffix| suffix.len() == 32 && suffix.bytes().all(|c| c.is_ascii_hexdigit()))
}
fn portable() -> bool {
    env::var_os("PORTABLE_EXECUTABLE_DIR").is_some()
        || env::var_os("PORTABLE_EXECUTABLE_FILE").is_some()
}
fn automatic_updates() -> bool {
    env::var_os("APPDATA")
        .and_then(|root| {
            fs::read(PathBuf::from(root).join(".minecraft-launcher/launcher-config.json")).ok()
        })
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_none_or(|config| config["automaticUpdatesEnabled"] != false)
}
struct Done(Shared);
impl Drop for Done {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).done = true;
    }
}
pub fn run() -> Result<()> {
    let root = env::current_exe()?
        .parent()
        .ok_or("Installationsordner fehlt")?
        .to_owned();
    #[cfg(windows)]
    let Some(_lock) = windows::acquire(&root)? else {
        let _ = windows::app_running(&root);
        return Ok(());
    };
    #[cfg(windows)]
    if windows::app_running(&root)? {
        return Ok(());
    }
    let state = root.join(".x-prelaunch");
    let (app_root, version) = active(&root, &state);
    // Recover incomplete writes left by a terminated download/extraction worker.
    if state.join("staging").exists() {
        fs::remove_dir_all(state.join("staging"))?;
    }
    if state.join("payload.download").exists() {
        fs::remove_file(state.join("payload.download"))?;
    }
    if !portable() && automatic_updates() {
        if let Some(release) = latest().filter(|release| newer(&release.version, &version)) {
            fs::create_dir_all(state.join("versions"))?;
            let shared = Arc::new(Mutex::new(Progress::default()));
            let worker_state = shared.clone();
            let install_state = state.clone();
            let (ready, wait_ready) = std::sync::mpsc::channel();
            let worker = std::thread::spawn(move || {
                let _done = Done(worker_state.clone());
                wait_ready
                    .recv()
                    .map_err(|_| "Das Update-Fenster konnte nicht geöffnet werden")?;
                install_and_start(&install_state, &release, &worker_state)
            });
            #[cfg(windows)]
            let _ = windows::window(&shared, ready);
            #[cfg(not(windows))]
            let _ = ready.send(());
            let result = worker
                .join()
                .map_err(|_| "Update-Prozess wurde unerwartet beendet")?;
            match result {
                Ok(mut child) => {
                    let _ = child.wait();
                    return Ok(());
                }
                Err(error) => {
                    show_error(&format!(
                        "Das Update konnte nicht abgeschlossen werden.\nDie bisherige Installation bleibt erhalten und wird nach dem Schließen dieser Meldung gestartet.\n\n{error}"
                    ));
                }
            }
        }
    }
    let mut child = launch(&app_root, None)?;
    child.wait()?; // Hold the pre-launch lock for the entire application lifetime.
    Ok(())
}
fn launch(root: &Path, health: Option<(&Path, &str)>) -> Result<Child> {
    let mut command = Command::new(root.join("X Launcher App.exe"));
    command
        .arg("--x-launcher-preflight-complete")
        .args(
            env::args_os()
                .skip(1)
                .filter(|a| a != "--x-launcher-preflight-complete"),
        )
        .current_dir(root)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env("X_LAUNCHER_RUST_PRELAUNCH", "1")
        .env_remove("X_LAUNCHER_HEALTH_FILE")
        .env_remove("X_LAUNCHER_HEALTH_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some((file, token)) = health {
        command
            .env("X_LAUNCHER_HEALTH_FILE", file)
            .env("X_LAUNCHER_HEALTH_TOKEN", token);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    Ok(command.spawn()?)
}
fn install_and_start(state: &Path, release: &Release, shared: &Shared) -> Result<Child> {
    let temporary = state.join("payload.download");
    let staging = state.join("staging");
    let mut candidate = None;
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    let result = (|| {
        progress(shared, 0, "Update wird geladen");
        let url = format!(
            "https://github.com/{REPOSITORY}/releases/download/v{}/X-{}-app.zip",
            release.version, release.version
        );
        let mut response = client(Duration::from_secs(600))?
            .get(url)
            .send()?
            .error_for_status()?;
        let digest = download(&mut response, &temporary, release, shared)?;
        progress(shared, 75, "Update wird installiert");
        extract(&temporary, &staging, shared)?;
        let manifest: Value =
            serde_json::from_slice(&fs::read(staging.join("prelaunch-version.json"))?)?;
        if manifest["version"] != release.version
            || !staging.join("X Launcher App.exe").is_file()
            || !staging.join("resources/app.asar").is_file()
        {
            return Err("Das Update enthält keine vollständige Launcher-Installation".into());
        }
        let hex = digest[..16]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let directory = format!("{}-{hex}", release.version);
        let installed = state.join("versions").join(&directory);
        if installed.exists() {
            fs::remove_dir_all(&installed)?;
        }
        fs::rename(&staging, &installed)?;
        candidate = Some(installed.clone());
        progress(shared, 100, "X Launcher startet");
        let health = state.join("health.json");
        if health.exists() {
            fs::remove_file(&health)?;
        }
        let token = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        );
        let mut pending = PendingChild::new(launch(&installed, Some((&health, &token)))?)?;
        let child = pending.child.as_mut().unwrap();
        let started = Instant::now();
        loop {
            if child.try_wait()?.is_some() {
                return Err("Die neue Launcher-Version wurde beim Start beendet".into());
            }
            if let Ok(bytes) = fs::read(&health) {
                if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                    if value["token"] == token
                        && value["version"] == release.version
                        && value["pid"] == child.id()
                    {
                        #[cfg(windows)]
                        windows::disarm_job(&pending.job)?;
                        atomic_json(
                            &state.join("active.json"),
                            &json!({"version": release.version, "directory": directory}),
                        )?;
                        let _ = fs::remove_file(&health);
                        return Ok(pending.child.take().unwrap());
                    }
                }
            }
            if started.elapsed() > Duration::from_secs(90) {
                return Err("Die neue Version hat ihren erfolgreichen Start nicht bestätigt. Die bisherige Version bleibt aktiv".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    })();
    let _ = fs::remove_file(&temporary);
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    if result.is_err() {
        if let Some(candidate) = candidate {
            let _ = fs::remove_dir_all(candidate);
        }
    }
    result
}
fn download(
    input: &mut impl Read,
    target: &Path,
    release: &Release,
    shared: &Shared,
) -> Result<Vec<u8>> {
    let mut output = File::create(target)?;
    let mut hash = Sha512::new();
    let mut buffer = [0u8; 131072];
    let mut received = 0u64;
    loop {
        let count = input.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        received += count as u64;
        if received > release.size {
            return Err("Download ist größer als angekündigt".into());
        }
        output.write_all(&buffer[..count])?;
        hash.update(&buffer[..count]);
        progress(
            shared,
            (received * 75 / release.size) as u32,
            "Update wird geladen",
        );
    }
    output.sync_all()?;
    drop(output);
    let digest = hash.finalize().to_vec();
    if received != release.size || STANDARD.encode(&digest) != release.sha512 {
        return Err("Der Download ist unvollständig oder seine Prüfsumme stimmt nicht".into());
    }
    Ok(digest)
}
struct PendingChild {
    child: Option<Child>,
    #[cfg(windows)]
    job: windows::Handle,
}
impl PendingChild {
    fn new(mut child: Child) -> Result<Self> {
        #[cfg(windows)]
        let job = match windows::job(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        Ok(Self {
            child: Some(child),
            #[cfg(windows)]
            job,
        })
    }
}
impl Drop for PendingChild {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            #[cfg(windows)]
            windows::terminate_job(&self.job);
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
fn extract(archive: &Path, destination: &Path, shared: &Shared) -> Result<()> {
    let mut zip = zip::ZipArchive::new(File::open(archive)?)?;
    if zip.len() > 100_000 {
        return Err("Zu viele Dateien im Update".into());
    }
    let mut total = 0u64;
    let mut paths = std::collections::HashSet::new();
    for index in 0..zip.len() {
        let file = zip.by_index(index)?;
        let relative = safe_entry(&file.name()?)?;
        if !paths.insert(relative.to_string_lossy().to_lowercase()) {
            return Err("Doppelter Dateipfad im Update".into());
        }
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("Verknüpfungen sind im Update nicht erlaubt".into());
        }
        total = total.checked_add(file.size()).ok_or("Update zu groß")?;
        if total > MAX_EXPANDED {
            return Err("Entpacktes Update ist zu groß".into());
        }
    }
    if total == 0 {
        return Err("Leeres Update".into());
    }
    fs::create_dir(destination)?;
    let mut completed = 0u64;
    let mut buffer = [0u8; 131072];
    for index in 0..zip.len() {
        let mut file = zip.by_index(index)?;
        let target = destination.join(safe_entry(&file.name()?)?);
        if file.is_dir() {
            fs::create_dir_all(target)?;
            continue;
        }
        fs::create_dir_all(target.parent().ok_or("Dateipfad fehlt")?)?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)?;
        let mut written = 0u64;
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            written += count as u64;
            completed += count as u64;
            if written > file.size() || completed > total {
                return Err("Ungültige Dateigröße im Update".into());
            }
            output.write_all(&buffer[..count])?;
            progress(
                shared,
                (75 + completed * 25 / total).min(99) as u32,
                "Update wird installiert",
            );
        }
        if written != file.size() {
            return Err("Unvollständige Update-Datei".into());
        }
        output.sync_all()?;
    }
    Ok(())
}
fn safe_entry(name: &str) -> Result<PathBuf> {
    let name = name.trim_end_matches('/');
    if name.is_empty() || name.contains('\\') || name.contains(':') || name.starts_with('/') {
        return Err("Unsicherer Update-Dateipfad".into());
    }
    for part in name.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part.chars().any(|c| c < ' ' || "<>\"|?*".contains(c))
            || [
                "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
                "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8",
                "LPT9",
            ]
            .contains(&stem.as_str())
        {
            return Err("Unsicherer Update-Dateipfad".into());
        }
    }
    Ok(PathBuf::from(name))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(windows)]
    fn mutex_serializes_bootstraps_until_the_owner_exits() {
        let temp = Temp::new();
        let guard = windows::acquire(&temp.0).unwrap().unwrap();
        let root = temp.0.clone();
        assert!(
            std::thread::spawn(move || windows::acquire(&root).unwrap().is_none())
                .join()
                .unwrap()
        );
        drop(guard);
        assert!(windows::acquire(&temp.0).unwrap().is_some());
    }
    #[test]
    #[cfg(windows)]
    fn failed_start_guard_terminates_the_new_process() {
        use std::os::windows::process::CommandExt;
        let child = Command::new("cmd.exe")
            .args(["/D", "/C", "ping -n 60 127.0.0.1 >NUL"])
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let pending = PendingChild::new(child).unwrap();
        let pid = pending.child.as_ref().unwrap().id();
        drop(pending);
        unsafe {
            use windows_sys::Win32::Foundation::*;
            use windows_sys::Win32::System::Threading::*;
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !process.is_null() {
                let mut code = 259;
                assert_ne!(GetExitCodeProcess(process, &mut code), 0);
                CloseHandle(process);
                assert_ne!(code, 259);
            }
        }
    }
    #[test]
    #[ignore = "requires X_LAUNCHER_TEST_PAYLOAD pointing to a built release ZIP"]
    fn built_release_extracts_with_the_production_installer() {
        let archive =
            PathBuf::from(env::var_os("X_LAUNCHER_TEST_PAYLOAD").expect("release payload path"));
        let temp = Temp::new();
        let state = shared();
        let target = temp.0.join("staging");
        extract(&archive, &target, &state).unwrap();
        let version: Value =
            serde_json::from_slice(&fs::read(target.join("prelaunch-version.json")).unwrap())
                .unwrap();
        assert_eq!(version["version"], VERSION);
        assert!(target.join("X Launcher App.exe").is_file());
        assert!(target.join("resources/app.asar").is_file());
        assert_eq!(state.lock().unwrap().percent, 99);
    }
    #[test]
    fn versions() {
        assert!(newer("1.10.0", "1.9.9"));
        assert!(!newer("1.2.3", "1.2.3"));
        assert!(!newer("../2", "1.0.0"));
    }
    #[test]
    fn paths() {
        for name in [
            "../app.exe",
            "/app.exe",
            "C:/app.exe",
            "a\\b",
            "a/../b",
            "a//b",
            "CON.txt",
            "a./b",
            "a/b:stream",
            "a/NUL",
        ] {
            assert!(safe_entry(name).is_err(), "{name}");
        }
        assert_eq!(
            safe_entry("resources/app.asar").unwrap(),
            PathBuf::from("resources/app.asar")
        );
    }
    #[test]
    fn metadata() {
        let value = json!({"schema": 1, "version": "1.6.0", "size": 100, "sha512": STANDARD.encode([0u8;64])});
        assert!(parse_release(value.to_string().as_bytes()).is_ok());
        assert!(
            parse_release(b"{\"schema\":1,\"version\":\"1.6.0\",\"size\":0,\"sha512\":\"bad\"}")
                .is_err()
        );
    }
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let path = env::temp_dir().join(format!(
                "x-prelaunch-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn shared() -> Shared {
        Arc::new(Mutex::new(Progress::default()))
    }
    fn archive(path: &Path, names: &[&str]) {
        let mut writer = zip::ZipWriter::new(File::create(path).unwrap());
        for name in names {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"payload").unwrap();
        }
        writer.finish().unwrap();
    }
    #[test]
    fn download_verifies_length_hash_and_real_progress() {
        let temp = Temp::new();
        let state = shared();
        let release = Release {
            version: "2.0.0".into(),
            size: 7,
            sha512: STANDARD.encode(Sha512::digest(b"payload")),
        };
        assert!(
            download(
                &mut &b"payload"[..],
                &temp.0.join("download"),
                &release,
                &state
            )
            .is_ok()
        );
        assert_eq!(state.lock().unwrap().percent, 75);
        for data in [&b"pay"[..], &b"payload-extra"[..], &b"corrupt"[..]] {
            assert!(download(&mut &*data, &temp.0.join("download"), &release, &shared()).is_err());
        }
    }
    #[test]
    fn extraction_rejects_traversal_and_case_collisions_before_writing() {
        let temp = Temp::new();
        let zip = temp.0.join("update.zip");
        let target = temp.0.join("staging");
        for entries in [
            vec!["../escaped"],
            vec!["resources/App.asar", "resources/app.asar"],
        ] {
            archive(&zip, &entries);
            assert!(extract(&zip, &target, &shared()).is_err());
            assert!(!target.exists());
        }
        assert!(!temp.0.join("escaped").exists());
    }
    #[test]
    fn extraction_flushes_files_but_reserves_completion_for_validation() {
        let temp = Temp::new();
        let zip = temp.0.join("update.zip");
        let target = temp.0.join("staging");
        let state = shared();
        archive(&zip, &["resources/app.asar", "X Launcher App.exe"]);
        extract(&zip, &target, &state).unwrap();
        assert_eq!(
            fs::read(target.join("resources/app.asar")).unwrap(),
            b"payload"
        );
        assert_eq!(state.lock().unwrap().percent, 99);
    }
    #[test]
    fn active_pointer_is_atomic_and_cannot_escape_versions_directory() {
        let temp = Temp::new();
        atomic_json(
            &temp.0.join("active.json"),
            &json!({"version":"999.0.0","directory":"../../outside"}),
        )
        .unwrap();
        assert_eq!(active(&temp.0, &temp.0), (temp.0.clone(), VERSION.into()));
        atomic_json(
            &temp.0.join("active.json"),
            &json!({"version":"999.0.1","directory":"bad"}),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(temp.0.join("active.json")).unwrap())
                .unwrap()["version"],
            "999.0.1"
        );
    }
}
