use crate::{fika, history::now, notify, profiles, schedule, settings, Core};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Mutex;

/// Ending name and the achievement ids that award it (the second is the PvE zone copy).
const ENDINGS: [(&str, [&str; 2]); 4] = [
    ("savior", ["68e8f0575eb7e5ce5000ba0a", "68f7635e006f73031b0336fa"]),
    ("survivor", ["68e8f02ff3a1196d1a05f2cb", "68f76335c3f68167b8029c18"]),
    ("debtor", ["68e8f04eb841bc8ac305350a", "68f76353c152253a5b01a612"]),
    ("fallen", ["68e8f042b8efa2bbeb009d89", "68f76344bc0e8927900279f0"]),
];

/// The 1.0 story chapters, each one a quest.
pub const CHAPTERS: [&str; 10] = [
    "68cbd33676fe74b1e80bfd91",
    "68cbcdc4c964ab83cc0c928e",
    "68da33fe00868edcb6025ac4",
    "68da36cf7cff54fc6109874a",
    "6900927ab7d28358f80b9421",
    "68e784b7fa3f1fa3770094ba",
    "6903d779fdfc4078740a4bd0",
    "69052e18e680c2d3e3034d3a",
    "68e3a35002661eb2d30ce387",
    "69d38381cea4b428690ea1d9",
];

/// Quest status of each chapter the profile has touched.
pub fn chapters(quests: Option<&serde_json::Value>) -> Vec<(&'static str, i64)> {
    let Some(list) = quests.and_then(|v| v.as_array()) else {
        return vec![];
    };
    CHAPTERS
        .iter()
        .filter_map(|id| {
            let q = list.iter().find(|q| q.get("qid").and_then(|v| v.as_str()) == Some(id))?;
            Some((*id, q.get("status")?.as_i64()?))
        })
        .collect()
}

const GOLD: u32 = 0xd9a441;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Escape {
    pub id: String,
    pub nickname: String,
    pub ending: String,
    pub when: u64,
    pub level: i64,
    pub raids: i64,
    pub survived: i64,
    pub kills: i64,
    pub secs_in_raid: i64,
    /// whether the Hub has played the ceremony for it
    pub shown: bool,
}

/// Endings in a profile's achievement map, with the unlock time.
pub fn in_achievements(achievements: Option<&serde_json::Value>) -> Vec<(String, u64)> {
    let Some(map) = achievements.and_then(|v| v.as_object()) else {
        return vec![];
    };
    ENDINGS
        .iter()
        .filter_map(|(name, ids)| {
            let when = ids.iter().find_map(|id| map.get(*id))?;
            Some((name.to_string(), when.as_u64().unwrap_or(0)))
        })
        .collect()
}

fn title(ending: &str) -> &str {
    match ending {
        "savior" => "Savior",
        "survivor" => "Survivor",
        "debtor" => "Debtor",
        _ => "Fallen",
    }
}

fn path() -> PathBuf {
    settings::install_dir().join("escapes.json")
}

static FILE: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    FILE.lock().unwrap_or_else(|e| e.into_inner())
}

/// None before the first scan of this install.
fn load() -> Option<Vec<Escape>> {
    serde_json::from_str(&std::fs::read_to_string(path()).ok()?).ok()
}

fn save(list: &[Escape]) {
    if let Ok(json) = serde_json::to_string_pretty(list) {
        let _ = settings::write_atomic(&path(), json.as_bytes());
    }
}

pub fn list() -> Vec<Escape> {
    let _g = lock();
    load().unwrap_or_default()
}

pub fn mark_shown() {
    let _g = lock();
    if let Some(mut list) = load() {
        list.iter_mut().for_each(|e| e.shown = true);
        save(&list);
    }
}

/// Records new endings. They outlive the profile, so a wipe or prestige keeps the wall.
pub fn check(core: &Core) {
    let Some(host) = crate::host_dir(&core.settings.lock().unwrap()) else {
        return;
    };
    let mut fresh = vec![];
    {
        let _g = lock();
        let before = load();
        // endings that predate the Hub are listed without a ceremony
        let baseline = before.is_none() && !path().exists();
        if before.is_none() && !baseline {
            return;
        }
        let mut list = before.unwrap_or_default();
        for p in profiles::list(&host).into_iter().filter(|p| !p.headless) {
            for (ending, when) in &p.endings {
                if list.iter().any(|e| e.id == p.id && &e.ending == ending) {
                    continue;
                }
                let e = Escape {
                    id: p.id.clone(),
                    nickname: p.nickname.clone(),
                    ending: ending.clone(),
                    when: if *when > 0 { *when } else { now() },
                    level: p.level,
                    raids: p.raids,
                    survived: p.survived,
                    kills: p.kills,
                    secs_in_raid: p.lifetime_secs,
                    shown: baseline,
                };
                if !baseline {
                    fresh.push(e.clone());
                }
                list.push(e);
            }
        }
        if baseline || !fresh.is_empty() {
            save(&list);
        }
    }
    for e in fresh {
        let head = format!("{} escaped Tarkov", e.nickname);
        let body = format!("{} ending · level {} · {} raids", title(&e.ending), e.level, e.raids);
        crate::history::record("escape", json!({ "nickname": e.nickname, "ending": e.ending }));
        notify::alert(core, notify::Kind::Info, &head, &body, notify::Open::Dashboard);
        schedule::discord_event(core, &head, &body, GOLD);
    }
}

/// Announces players who have just loaded onto Terminal.
pub fn watch_terminal(core: &Core, lobby: &fika::Lobby) {
    static THERE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    let here: BTreeSet<String> = lobby
        .players
        .iter()
        .filter(|p| p.activity == 1 && p.location.as_deref().is_some_and(|l| l.eq_ignore_ascii_case("terminal")))
        .map(|p| p.nickname.clone())
        .collect();
    let mut there = THERE.lock().unwrap_or_else(|e| e.into_inner());
    let new: Vec<&str> = here.difference(&there).map(String::as_str).collect();
    if !new.is_empty() {
        let head = format!("{} reached Terminal", new.join(", "));
        let body = "The way out of Tarkov is open.";
        notify::alert(core, notify::Kind::Info, &head, body, notify::Open::Dashboard);
        schedule::discord_event(core, &head, body, GOLD);
    }
    *there = here;
}
