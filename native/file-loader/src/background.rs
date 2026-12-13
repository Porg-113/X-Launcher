use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::{self, BufRead, Read, Write}, path::Path, sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}}, thread};

#[derive(Default)]
struct ArchiveCache { file: String, entries: Vec<Value> }
impl ArchiveCache {
    fn run(&mut self, request: &Value) -> Result<Value, String> {
        let file = request["file"].as_str().ok_or("missing cache path")?;
        if self.file != file {
            self.file = file.into(); self.entries.clear();
            if fs::metadata(file).is_ok_and(|m| m.len() <= 48 * 1024 * 1024) {
                if let Ok(bytes) = fs::read(file) {
                    if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                        if value["version"] == 2 { self.entries = value["files"].as_array().cloned().unwrap_or_default(); }
                    }
                }
            }
        }
        let files = request["files"].as_array().ok_or("missing files")?;
        if request["operation"] == "read" {
            let index: HashMap<_, _> = self.entries.iter().filter_map(|entry| Some((entry["path"].as_str()?, entry))).collect();
            return Ok(json!(files.iter().filter_map(|file| index.get(file.as_str()?).copied()).collect::<Vec<_>>()));
        }
        if request["operation"] != "write" { return Err("unknown archive operation".into()); }
        for entry in files {
            if !entry["path"].is_string() || !entry["stamp"].is_string() || !entry["entries"].is_array() { return Err("invalid cache entry".into()); }
            self.entries.retain(|saved| saved["path"] != entry["path"]);
            self.entries.push(entry.clone());
        }
        let mut size = 0;
        let mut saved = Vec::new();
        for entry in self.entries.iter().rev() {
            let bytes = serde_json::to_vec(entry).map_err(|e|e.to_string())?;
            if size + bytes.len() > 44 * 1024 * 1024 { continue; }
            size += bytes.len(); saved.push(entry.clone());
        }
        saved.reverse();
        let destination = Path::new(file);
        if let Some(parent) = destination.parent() { fs::create_dir_all(parent).map_err(|e|e.to_string())?; }
        let temporary = destination.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&temporary, serde_json::to_vec(&json!({"version":2,"files":saved})).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        fs::rename(&temporary, destination).map_err(|e|e.to_string())?;
        self.entries = saved;
        Ok(json!(true))
    }
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let cache = Arc::new(Mutex::new(ArchiveCache::default()));
    let output = Arc::new(Mutex::new(io::stdout()));
    let active = Arc::new(AtomicUsize::new(0));
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.len() > 48 * 1024 * 1024 { return Err("request too large".into()); }
        let request: Value = serde_json::from_str(&line)?;
        while active.load(Ordering::Relaxed) >= 8 { thread::sleep(std::time::Duration::from_millis(1)); }
        active.fetch_add(1, Ordering::Relaxed);
        let (cache, output, active) = (cache.clone(), output.clone(), active.clone());
        thread::spawn(move || {
            let result = match request["command"].as_str() {
                Some("archive-cache") => cache.lock().unwrap().run(&request["payload"]),
                Some("modrinth") => crate::modrinth::run(&request["payload"]).map_err(|e|e.to_string()),
                Some("remove-paths") => remove_paths(&request["payload"]),
                Some("copy-file") => copy_file(&request["payload"]),
                Some("reconcile-x-client") => reconcile_x_client(&request["payload"]),
                Some("ping") => Ok(json!({"pid":std::process::id(),"backend":"rust"})),
                _ => Err("unknown background command".into())
            };
            let reply = match result { Ok(result) => json!({"id":request["id"],"result":result}), Err(error) => json!({"id":request["id"],"error":error}) };
            if let Ok(mut writer) = output.lock() {
                let _ = serde_json::to_writer(&mut *writer, &reply); let _ = writer.write_all(b"\n"); let _ = writer.flush();
            }
            active.fetch_sub(1, Ordering::Relaxed);
        });
    }
    while active.load(Ordering::Relaxed) > 0 { thread::sleep(std::time::Duration::from_millis(1)); }
    Ok(())
}

// Keep X Client's own Fabric mod from being loaded with a mismatched game
// version, and collapse stale copies left behind by interrupted upgrades.
fn reconcile_x_client(payload: &Value) -> Result<Value, String> {
    let mods_dir = Path::new(payload["modsDir"].as_str().ok_or("missing mods directory")?);
    let disabled_dir = Path::new(payload["disabledDir"].as_str().ok_or("missing disabled-mod directory")?);
    let minecraft_version = payload["minecraftVersion"].as_str().ok_or("missing Minecraft version")?;
    let loader = payload["loader"].as_str().unwrap_or("fabric");
    if minecraft_version.trim().is_empty() { return Err("empty Minecraft version".into()); }
    if !mods_dir.is_dir() { return Ok(json!({"disabled": [], "duplicates": []})); }
    if loader.eq_ignore_ascii_case("vanilla") {
        fs::create_dir_all(disabled_dir).map_err(|e| e.to_string())?;
        let mut disabled = Vec::new();
        for entry in fs::read_dir(mods_dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if !path.is_file() || path.extension().and_then(|v| v.to_str()).map_or(true, |v| !v.eq_ignore_ascii_case("jar")) { continue; }
            if read_fabric_manifest(&path).is_err() { continue; }
            move_to_unique_disabled(&path, disabled_dir)?;
            disabled.push(path.to_string_lossy().to_string());
        }
        return Ok(json!({"disabled": disabled, "duplicates": []}));
    }
    let mut candidates = Vec::new();
    for entry in fs::read_dir(mods_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|v| v.to_str()).map_or(true, |v| !v.eq_ignore_ascii_case("jar")) { continue; }
        let file_name = path.file_name().and_then(|v| v.to_str()).unwrap_or("").to_lowercase();
        let manifest = match read_fabric_manifest(&path) { Ok(value) => value, Err(_) => continue };
        let mod_id = manifest["id"].as_str().unwrap_or("").to_lowercase();
        if mod_id != "x-client" && mod_id != "x-launcher-menu" && !file_name.starts_with("x-launcher-menu") { continue; }
        candidates.push((path, true, "x-client".to_string()));
    }
    candidates.sort_by_key(|(path, compatible, _)| (!*compatible, path.file_name().and_then(|v|v.to_str()).map_or(true, |v| !v.eq_ignore_ascii_case("x-launcher-menu.jar"))));
    fs::create_dir_all(disabled_dir).map_err(|e| e.to_string())?;
    let mut kept_ids = std::collections::HashSet::new();
    let mut disabled = Vec::new();
    let mut duplicates = Vec::new();
    for (path, compatible, mod_id) in candidates {
        let duplicate = !kept_ids.insert(mod_id.clone());
        if compatible && !duplicate { continue; }
        move_to_unique_disabled(&path, disabled_dir)?;
        if duplicate { duplicates.push(path.to_string_lossy().to_string()); }
        else { disabled.push(path.to_string_lossy().to_string()); }
    }
    Ok(json!({"disabled": disabled, "duplicates": duplicates}))
}

fn move_to_unique_disabled(path: &Path, disabled_dir: &Path) -> Result<(), String> {
    let name = path.file_name().ok_or("invalid mod file path")?;
    let mut destination = disabled_dir.join(name);
    if destination.exists() {
        let stem = path.file_stem().and_then(|v| v.to_str()).unwrap_or("mod");
        let ext = path.extension().and_then(|v|v.to_str()).unwrap_or("jar");
        let mut suffix = 2;
        loop {
            destination = disabled_dir.join(format!("{stem}-{suffix}.{ext}"));
            if !destination.exists() { break; }
            suffix += 1;
        }
    }
    fs::rename(path, &destination).or_else(|_| fs::copy(path, &destination).and_then(|_| fs::remove_file(path))).map_err(|e| e.to_string())?;
    Ok(())
}

fn read_fabric_manifest(path: &Path) -> Result<Value, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let mut entry = archive.by_name("fabric.mod.json").map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}


fn remove_paths(payload: &Value) -> Result<Value, String> {
    let paths = payload["paths"].as_array().ok_or("missing paths")?;
    let mut removed = Vec::with_capacity(paths.len());
    for value in paths {
        let raw = value.as_str().ok_or("invalid path")?;
        if raw.trim().is_empty() { return Err("empty path".into()); }
        let path = Path::new(raw);
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => fs::remove_dir_all(path),
            Ok(_) => fs::remove_file(path),
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        }.map_err(|error| error.to_string())?;
        removed.push(raw);
    }
    Ok(json!(removed))
}

fn copy_file(payload: &Value) -> Result<Value, String> {
    let source = payload["source"].as_str().ok_or("missing source")?;
    let destination = payload["destination"].as_str().ok_or("missing destination")?;
    if source.trim().is_empty() || destination.trim().is_empty() { return Err("empty path".into()); }
    fs::copy(source, destination).map_err(|error| error.to_string())?;
    Ok(json!(true))
}
