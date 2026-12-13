use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Cursor, Read, Seek},
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

const ENTRY_LIMIT: u64 = 512 * 1024;
mod repair_plan;
mod bundle_variants;
mod modrinth;
mod background;

fn read_entry<R: Read + Seek>(archive: &mut zip::ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    let entry = archive.by_name(name).ok()?;
    if entry.size() > ENTRY_LIMIT {
        return None;
    }
    let mut data = Vec::new();
    entry.take(ENTRY_LIMIT + 1).read_to_end(&mut data).ok()?;
    (data.len() as u64 <= ENTRY_LIMIT).then_some(data)
}

fn inspect(path: &str) -> Option<Value> {
    let mut archive = zip::ZipArchive::new(File::open(path).ok()?).ok()?;
    let bytes = read_entry(&mut archive, "fabric.mod.json")?;
    // Preserve the original bytes even when a mod ships malformed JSON;
    // validation and its existing error handling remain in JavaScript.
    let manifest: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let mut entries = serde_json::Map::new();
    entries.insert(
        "fabric.mod.json".into(),
        Value::String(STANDARD.encode(&bytes)),
    );
    let icon = match &manifest["icon"] {
        Value::String(name) => Some(name.as_str()),
        Value::Object(names) => names
            .get("128")
            .or_else(|| names.values().next())
            .and_then(Value::as_str),
        _ => None,
    };
    if let Some(name) = icon
        && let Some(data) = read_entry(&mut archive, name)
    {
        entries.insert(name.into(), Value::String(STANDARD.encode(data)));
    }
    // Send only nested manifests to JavaScript, avoiding repeated decompression
    // of dependency JARs during each dependency-resolution pass.
    if let Some(jars) = manifest["jars"].as_array() {
        let mut metadata_bytes = 0;
        for jar in jars.iter().take(128) {
            let Some(name) = jar["file"].as_str() else { continue };
            let Some(data) = read_entry(&mut archive, name) else { continue };
            let Ok(mut nested) = zip::ZipArchive::new(Cursor::new(data)) else { continue };
            if let Some(metadata) = read_entry(&mut nested, "fabric.mod.json") {
                metadata_bytes += metadata.len();
                if metadata_bytes > 256 * 1024 { break; }
                entries.insert(format!("{name}!/fabric.mod.json"), Value::String(STANDARD.encode(metadata)));
            }
        }
    }
    Some(json!({ "path": path, "entries": entries }))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--background-service") { return background::run(); }
    let mut input = String::new();
    io::stdin()
        .take(4 * 1024 * 1024)
        .read_to_string(&mut input)?;
    if std::env::args().nth(1).as_deref() == Some("--modrinth-fetch") {
        let request: Value = serde_json::from_str(&input)?;
        serde_json::to_writer(io::stdout().lock(), &modrinth::run(&request)?)?;
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--select-bundle-variants") {
        let request: Value = serde_json::from_str(&input)?;
        serde_json::to_writer(io::stdout().lock(), &bundle_variants::select(&request)?)?;
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--plan-mod-repair") {
        let nodes: Vec<Value> = serde_json::from_str(&input)?;
        if nodes.len() > 4096 { return Err("too many mods".into()); }
        serde_json::to_writer(io::stdout().lock(), &repair_plan::plan(&nodes))?;
        return Ok(());
    }
    let paths: Vec<String> = serde_json::from_str(&input)?;
    if paths.len() > 4096 {
        return Err("too many archives".into());
    }
    let cursor = AtomicUsize::new(0);
    let results = Mutex::new(Vec::new());
    let workers = thread::available_parallelism()
        .map_or(2, usize::from)
        .min(4)
        .min(paths.len());
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    let index = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some(path) = paths.get(index) else {
                        break;
                    };
                    if let Some(result) = inspect(path) {
                        results.lock().unwrap().push(result);
                    }
                }
            });
        }
    });
    serde_json::to_writer(io::stdout().lock(), &*results.lock().unwrap())?;
    Ok(())
}
