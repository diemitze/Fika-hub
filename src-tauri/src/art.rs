use base64::Engine;
use std::path::{Component, Path};

/// The game's own picture of a map as a data URL, read from an SPT install.
pub fn map_art(install: &Path, map: &str) -> Option<String> {
    let data = crate::install::spt_root(install)?.join("SPT_Data");
    let rel = if map.is_empty() {
        // the satellite view, shown between raids
        "banners/67e404ffbec96f5d8e097333.jpg".to_string()
    } else {
        // the name comes from the server, so it must not leave the locations folder
        if !map.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return None;
        }
        let base = data.join("database/locations").join(map.to_lowercase()).join("base.json");
        let base: serde_json::Value = serde_json::from_slice(&std::fs::read(base).ok()?).ok()?;
        // the first banner is the map, the rest are shared between maps
        base["Banners"][0]["pic"]["path"].as_str()?.to_string()
    };
    let rel = Path::new(&rel);
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let bytes = std::fs::read(data.join("images").join(rel)).ok()?;
    let mime = if bytes.starts_with(b"\x89PNG") { "png" } else { "jpeg" };
    let body = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/{mime};base64,{body}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_map_banner_and_rejects_bad_names() {
        let dir = std::env::temp_dir().join(format!("fikahub-art-{}", std::process::id()));
        let data = dir.join("SPT_Runtime/SPT_Data");
        std::fs::create_dir_all(data.join("database/locations/woods")).unwrap();
        std::fs::create_dir_all(data.join("images/banners")).unwrap();
        std::fs::write(dir.join("SPT_Runtime/SPT.Server.exe"), b"").unwrap();
        std::fs::write(data.join("images/banners/a.png"), b"\x89PNG").unwrap();
        let base = data.join("database/locations/woods/base.json");
        std::fs::write(&base, r#"{"Banners":[{"pic":{"path":"banners/a.png"}}]}"#).unwrap();
        assert_eq!(map_art(&dir, "Woods").as_deref(), Some("data:image/png;base64,iVBORw=="));
        assert_eq!(map_art(&dir, "../woods"), None);
        std::fs::write(&base, r#"{"Banners":[{"pic":{"path":"../../secret"}}]}"#).unwrap();
        assert_eq!(map_art(&dir, "woods"), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
