use serde_json::{Value, json};
use std::collections::BTreeMap;

// Version predicates are evaluated by the launcher's Fabric matcher. Rust
// computes the dependency closure before any JAR is moved.
pub fn plan(nodes: &[Value]) -> Value {
    let mut disabled = BTreeMap::<String, String>::new();
    let by_path: BTreeMap<_, _> = nodes.iter().filter_map(|node| node["path"].as_str().map(|path| (path, node))).collect();
    loop {
        let mut changed = false;
        for node in nodes {
            let Some(path) = node["path"].as_str() else { continue };
            if disabled.contains_key(path) { continue; }
            let mut reason = node["reason"].as_str().unwrap_or("").to_owned();
            if reason.is_empty() {
                if let Some(groups) = node["requires"].as_array() {
                    for group in groups {
                        let Some(providers) = group.as_array() else { continue };
                        if providers.iter().all(|p| p.as_str().is_some_and(|p| disabled.contains_key(p))) {
                            reason = "A required mod is unavailable or incompatible.".into();
                            break;
                        }
                    }
                }
            }
            if !reason.is_empty() {
                disabled.insert(path.into(), reason);
                changed = true;
            }
        }
        if changed { continue; }
        for node in nodes {
            let Some(path) = node["path"].as_str() else { continue };
            if disabled.contains_key(path) { continue; }
            let Some(other_path) = node["breaks"].as_array().into_iter().flatten().filter_map(Value::as_str)
                .find(|other| *other != path && by_path.contains_key(other) && !disabled.contains_key(*other)) else { continue };
            let other = by_path[other_path];
            let rank = |value: &Value| (value["protected"] == true, value["priority"].as_i64().unwrap_or(0));
            let (loser, winner) = if rank(node) > rank(other) { (other_path, node) } else { (path, other) };
            let label = winner["label"].as_str().unwrap_or("another active mod");
            disabled.insert(loser.into(), format!("Incompatible with {label}."));
            changed = true;
            break;
        }
        if !changed { break; }
    }
    let blocked: Vec<_> = nodes.iter().filter(|n| n["protected"] == true)
        .filter_map(|n| n["path"].as_str()).filter(|p| disabled.contains_key(*p)).collect();
    json!({ "disabled": disabled, "blocked": blocked })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closes_dependencies_and_reports_protected_mods() {
        let result = plan(&[
            json!({"path":"dependent", "protected":true, "requires":[["cookery"]]}),
            json!({"path":"cookery", "reason":"breaks kaleidoscope_end"}),
            json!({"path":"silicon", "reason":"requires Minecraft 26.2"}),
            json!({"path":"safe", "requires":[["cookery", "alternative"]]}),
            json!({"path":"alternative"}),
        ]);
        assert_eq!(result["disabled"].as_object().unwrap().len(), 3);
        assert_eq!(result["blocked"], json!(["dependent"]));
        assert!(result["disabled"].get("safe").is_none());
    }
}
