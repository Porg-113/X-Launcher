use serde_json::Value;
use std::{collections::HashSet, fs::File, io::Write};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

pub fn select(request: &Value) -> Result<Value, Box<dyn std::error::Error>> {
    let source = request["source"].as_str().ok_or("missing source")?;
    let target = request["target"].as_str().ok_or("missing target")?;
    if source == target { return Err("source and target must differ".into()); }
    let keep: HashSet<String> = request["keep"].as_array().ok_or("missing keep list")?
        .iter().map(|v| v.as_str().map(str::to_owned).ok_or("invalid entry"))
        .collect::<Result<_, _>>()?;
    let mut archive = ZipArchive::new(File::open(source)?)?;
    let mut manifest: Value = {
        let entry = archive.by_name("fabric.mod.json")?;
        if entry.size() > 512 * 1024 { return Err("manifest too large".into()); }
        serde_json::from_reader(entry)?
    };
    let jars = manifest["jars"].as_array().ok_or("missing nested jars")?;
    let listed: HashSet<String> = jars.iter().filter_map(|j| j["file"].as_str().map(str::to_owned)).collect();
    if keep.is_empty() || !keep.is_subset(&listed) { return Err("invalid nested selection".into()); }
    // Every retained entry must be present before creating the result.
    for name in &keep { archive.by_name(name)?; }
    let removed: HashSet<_> = listed.difference(&keep).cloned().collect();
    manifest["jars"] = Value::Array(jars.iter()
        .filter(|j| j["file"].as_str().is_some_and(|n| keep.contains(n))).cloned().collect());
    let mut writer = ZipWriter::new(File::create_new(target)?);
    for index in 0..archive.len() {
        let entry = archive.by_index(index)?;
        let name = entry.name()?;
        if name == "fabric.mod.json" || removed.contains(name.as_ref()) { continue; }
        // Copy original compressed payloads, classes, resources and licenses.
        writer.raw_copy_file(entry)?;
    }
    writer.start_file("fabric.mod.json", SimpleFileOptions::default())?;
    writer.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
    writer.finish()?.sync_all()?;
    Ok(serde_json::json!({"removed": removed.len()}))
}
