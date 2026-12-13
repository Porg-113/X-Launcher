use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path, sync::{Mutex, OnceLock, atomic::{AtomicUsize, Ordering}}, thread, time::Duration};

fn shared_client() -> Result<reqwest::blocking::Client, Box<dyn std::error::Error>> {
    static CLIENT: OnceLock<Mutex<Option<reqwest::blocking::Client>>> = OnceLock::new();
    let mut saved = CLIENT.get_or_init(|| Mutex::new(None)).lock().unwrap();
    if let Some(client) = saved.as_ref() { return Ok(client.clone()); }
    let client = reqwest::blocking::Client::builder().connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5)).redirect(reqwest::redirect::Policy::none())
        .user_agent("X-Launcher/Modrinth (Porg-113/X-Launcher)").build()?;
    *saved = Some(client.clone());
    Ok(client)
}

fn fetch(client: &reqwest::blocking::Client, directory: &Path, raw: &str, refresh: bool) -> Result<Value, Box<dyn std::error::Error>> {
    let url = reqwest::Url::parse(raw)?;
    let api = url.host_str() == Some("api.modrinth.com") && url.path() == "/v2/search";
    let icon = url.host_str() == Some("cdn.modrinth.com");
    if url.scheme() != "https" || !(api || icon) || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err("invalid Modrinth URL".into());
    }
    let key = format!("{:x}", Sha256::digest(raw.as_bytes()));
    let file = directory.join(format!("{key}.json"));
    let ttl = if api { 120 } else { 7 * 24 * 3600 };
    if !refresh && fs::metadata(&file).and_then(|m| m.modified()).ok()
        .and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() < ttl)
        && let Ok(bytes) = fs::read(&file)
        && bytes.len() <= 4 * 1024 * 1024
        && let Ok(cached) = serde_json::from_slice::<Value>(&bytes)
        && cached["url"] == raw && cached["data"].is_string() {
        return Ok(cached);
    }
    let response = client.get(url).send()?.error_for_status()?;
    let mime = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("")
        .split(';').next().unwrap_or("").trim().to_lowercase();
    if (api && mime != "application/json") || (icon && !["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml", "image/avif"].contains(&mime.as_str())) {
        return Err("invalid Modrinth content type".into());
    }
    let limit = if api { 2 * 1024 * 1024 } else { 512 * 1024 };
    let mut bytes = Vec::new();
    response.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit { return Err("Modrinth response too large".into()); }
    if api { serde_json::from_slice::<Value>(&bytes)?; }
    let result = json!({ "url": raw, "type": mime, "data": STANDARD.encode(&bytes) });
    let temporary = directory.join(format!("{key}.{}.tmp", std::process::id()));
    if fs::write(&temporary, serde_json::to_vec(&result)?).is_ok() {
        if fs::rename(&temporary, &file).is_err() { let _ = fs::remove_file(&temporary); }
    }
    Ok(result)
}

pub fn run(request: &Value) -> Result<Value, Box<dyn std::error::Error>> {
    let directory = Path::new(request["cacheDir"].as_str().ok_or("missing cache directory")?);
    fs::create_dir_all(directory)?;
    // Bound persistent cache growth, even after browsing many projects.
    let mut files: Vec<_> = fs::read_dir(directory)?.filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path()))).collect();
    if files.len() > 512 {
        files.sort_by_key(|entry| entry.0);
        for (_, file) in files.iter().take(files.len() - 512) { let _ = fs::remove_file(file); }
    }
    let urls = request["urls"].as_array().ok_or("missing URLs")?;
    if urls.len() > 24 { return Err("too many URLs".into()); }
    let client = shared_client()?;
    let cursor = AtomicUsize::new(0);
    let results = Mutex::new(Vec::new());
    thread::scope(|scope| {
        for _ in 0..6.min(urls.len()) {
            let (client, cursor, results) = (&client, &cursor, &results);
            scope.spawn(move || loop {
                let index = cursor.fetch_add(1, Ordering::Relaxed);
                let Some(raw) = urls.get(index).and_then(Value::as_str) else { break };
                if let Ok(result) = fetch(client, directory, raw, request["forceRefresh"].as_bool().unwrap_or(false)) {
                    results.lock().unwrap().push(result);
                }
            });
        }
    });
    Ok(json!(results.into_inner().unwrap()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_untrusted_urls_without_network() {
        let client = reqwest::blocking::Client::new();
        for url in ["http://cdn.modrinth.com/a", "https://example.com/a", "https://api.modrinth.com/v2/project/a", "https://user@cdn.modrinth.com/a"] {
            assert!(fetch(&client, Path::new("."), url, false).is_err());
        }
    }
}
