use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

const ROUBLE_TPL: &str = "5449016a4bdc2d6f028b456f";

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub username: String,
    pub nickname: String,
    pub side: String,
    pub edition: String,
    pub level: i64,
    pub experience: i64,
    /// XP where this level starts and where the next one does (0 when maxed or unknown)
    pub xp_start: i64,
    pub xp_next: i64,
    pub prestige: i64,
    pub raids: i64,
    pub survived: i64,
    pub kills: i64,
    pub deaths: i64,
    pub pmc_kills: i64,
    pub boss_kills: i64,
    pub scav_kills: i64,
    pub headshots: i64,
    /// Story endings reached, with the unlock time
    pub endings: Vec<(String, u64)>,
    /// 1 to 7, 0 while unranked
    pub league_rank: i64,
    pub league_points: i64,
    /// points the next rank needs, 0 at the top or when unknown
    pub league_next: i64,
    /// None before SPT 5.0
    pub tar_coins: Option<i64>,
    pub win_streak: i64,
    pub longest_streak: i64,
    pub lifetime_secs: i64,
    pub bodies_looted: i64,
    pub roubles: i64,
    pub last_session: i64,
    pub headless: bool,
    pub valid: bool,
    pub saved_ago: u64,
}

// Counters are a flat list of {Key:[...], Value}; whole keys are joined with "/" so
// "Kills" doesn't swallow "KilledBoss" and friends.
pub fn counters(pmc: Option<&Value>) -> HashMap<String, i64> {
    let mut c = HashMap::new();
    if let Some(items) = pmc
        .and_then(|p| p.pointer("/Stats/Eft/OverallCounters/Items"))
        .and_then(|v| v.as_array())
    {
        for it in items {
            let key = it
                .get("Key")
                .and_then(|k| k.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join("/"))
                .unwrap_or_default();
            c.insert(key, it.get("Value").and_then(|v| v.as_i64()).unwrap_or(0));
        }
    }
    c
}

/// Running totals of the server's level table, read once from globals.json.
static XP_TABLE: Mutex<Option<Vec<i64>>> = Mutex::new(None);

fn level_bounds(profile: &Path, level: i64) -> (i64, i64) {
    let mut g = XP_TABLE.lock().unwrap();
    if g.is_none() {
        // <root>/user/profiles/<id>.json, globals sit in <root>/SPT_Data/database
        let table = profile
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(|root| root.join("SPT_Data").join("database").join("globals.json"))
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.pointer("/config/exp/level/exp_table").and_then(|t| t.as_array().cloned()))
            .map(|t| {
                let mut total = 0;
                t.iter()
                    .map(|e| {
                        total += e.get("exp").and_then(|x| x.as_i64()).unwrap_or(0);
                        total
                    })
                    .collect::<Vec<i64>>()
            })
            .unwrap_or_default();
        if table.is_empty() {
            return (0, 0);
        }
        *g = Some(table);
    }
    let t = g.as_ref().unwrap();
    let i = (level - 1).max(0) as usize;
    match (t.get(i), t.get(i + 1)) {
        (Some(a), Some(b)) => (*a, *b),
        _ => (0, 0),
    }
}

type Stamp = (u64, std::time::SystemTime);
static CACHE: Mutex<Option<HashMap<std::path::PathBuf, (Stamp, Profile)>>> = Mutex::new(None);

fn age(t: std::time::SystemTime) -> u64 {
    t.elapsed().map(|d| d.as_secs()).unwrap_or(0)
}

/// Profiles run to several MB and get polled every few seconds, so unchanged files aren't reparsed.
pub fn read(path: &Path) -> Option<Profile> {
    let stamp = std::fs::metadata(path).ok().and_then(|m| Some((m.len(), m.modified().ok()?)))?;
    if let Some((_, p)) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(path).filter(|(s, _)| *s == stamp) {
        return Some(Profile { saved_ago: age(stamp.1), ..p.clone() });
    }
    // failures aren't cached, a half-written file is retried next time
    let p = parse(path)?;
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(path.to_path_buf(), (stamp, p.clone()));
    Some(Profile { saved_ago: age(stamp.1), ..p })
}

fn parse(path: &Path) -> Option<Profile> {
    let file = std::fs::File::open(path).ok()?;
    let root: Value = serde_json::from_reader(std::io::BufReader::new(file)).ok()?;

    let info = root.get("info")?;
    let pmc = root.pointer("/characters/pmc");
    let pinfo = pmc.and_then(|p| p.get("Info"));

    let s = |v: Option<&Value>, k: &str| -> String { v.and_then(|v| v.get(k)).and_then(|x| x.as_str()).unwrap_or("").to_string() };
    let n = |v: Option<&Value>, k: &str| -> i64 { v.and_then(|v| v.get(k)).and_then(|x| x.as_i64()).unwrap_or(0) };

    let username = s(Some(info), "username");
    let id = s(Some(info), "id");
    if id.is_empty() {
        return None;
    }

    let c = counters(pmc);
    let ctr = |k: &str| *c.get(k).unwrap_or(&0);

    let roubles = pmc
        .and_then(|p| p.pointer("/Inventory/items"))
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter(|i| i.get("_tpl").and_then(|t| t.as_str()) == Some(ROUBLE_TPL))
                .map(|i| i.pointer("/upd/StackObjectsCount").and_then(|v| v.as_i64()).unwrap_or(1))
                .sum()
        })
        .unwrap_or(0);

    let valid = pmc.is_some()
        && root.pointer("/characters/scav").is_some()
        && root.get("dialogues").is_some()
        && root.get("inraid").is_some()
        && root.get("insurance").is_some();

    let nickname = s(pinfo, "Nickname");
    let bounds = level_bounds(path, n(pinfo, "Level"));
    Some(Profile {
        headless: username.to_lowercase().starts_with("headless_"),
        nickname: if nickname.is_empty() { username.clone() } else { nickname },
        id,
        username,
        side: s(pinfo, "Side"),
        edition: s(Some(info), "edition"),
        level: n(pinfo, "Level"),
        experience: n(pinfo, "Experience"),
        xp_start: bounds.0,
        xp_next: bounds.1,
        prestige: n(pinfo, "PrestigeLevel"),
        raids: ctr("Sessions/Pmc"),
        survived: ctr("ExitStatus/Survived/Pmc"),
        kills: ctr("Kills"),
        deaths: ctr("Deaths"),
        pmc_kills: ctr("KilledPmc"),
        boss_kills: ctr("KilledBoss"),
        scav_kills: ctr("KilledSavage"),
        headshots: ctr("HeadShots"),
        win_streak: ctr("CurrentWinStreak/Pmc"),
        longest_streak: ctr("LongestWinStreak/Pmc"),
        lifetime_secs: ctr("LifeTime/Pmc"),
        bodies_looted: ctr("BodiesLooted"),
        roubles,
        last_session: pmc
            .and_then(|p| p.pointer("/Stats/Eft/LastSessionDate"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0),
        valid,
        saved_ago: 0,
        league_rank: n(pmc, "LeagueRank"),
        league_points: 0,
        league_next: 0,
        tar_coins: pmc.and_then(|p| p.get("TarCoinBalance")).and_then(|v| v.as_i64()),
        endings: crate::escapes::in_achievements(pmc.and_then(|p| p.get("Achievements"))),
    })
}

/// SPT has no league of its own. The ShopExtras mod runs one and keeps the points in its folder.
struct League {
    points: HashMap<String, i64>,
    steps: Vec<i64>,
}

impl League {
    fn load(profiles: &Path) -> Option<Self> {
        let dir = profiles.parent()?.join("mods").join("ShopExtras");
        if !dir.join("ShopExtras.dll").is_file() {
            return None;
        }
        let read = |rel: &str| serde_json::from_slice::<Value>(&std::fs::read(dir.join(rel)).ok()?).ok();
        let points = read("Data/ranks.json")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|(id, r)| Some((id.clone(), r.get("Points")?.as_i64()?)))
            .collect();
        let steps = read("Config/config.json")
            .and_then(|v| Some(v.get("RankPoints")?.as_array()?.iter().filter_map(|n| n.as_i64()).collect()))
            .unwrap_or_else(|| vec![0, 40, 100, 180, 280, 400, 550]);
        Some(Self { points, steps })
    }

    /// Points, rank and what the next rank needs, counted the way the mod does it.
    fn standing(&self, id: &str) -> (i64, i64, i64) {
        let points = self.points.get(id).copied().unwrap_or(0);
        let rank = self.steps.iter().filter(|s| points >= **s).count().clamp(1, 7);
        let next = if rank < 7 { self.steps.get(rank).copied().unwrap_or(0) } else { 0 };
        (points, rank as i64, next)
    }
}

pub fn list(host: &Path) -> Vec<Profile> {
    let Some(dir) = crate::install::profiles_dir(host) else {
        return vec![];
    };
    let Ok(rd) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out: Vec<Profile> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("json")).unwrap_or(false))
        .filter_map(|p| read(&p))
        .collect();
    if let Some(league) = League::load(&dir) {
        for p in &mut out {
            (p.league_points, p.league_rank, p.league_next) = league.standing(&p.id);
        }
    }
    out.sort_by_key(|p| (p.headless, p.saved_ago));
    out
}

pub fn headless_ids(host: &Path) -> Vec<String> {
    list(host).into_iter().filter(|p| p.headless).map(|p| p.id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn league_standing_follows_the_points() {
        let league = League {
            points: [("a", 9), ("b", 40), ("c", 900)].map(|(id, n)| (id.to_string(), n)).into(),
            steps: vec![0, 40, 100, 180, 280, 400, 550],
        };
        assert_eq!(league.standing("a"), (9, 1, 40));
        assert_eq!(league.standing("b"), (40, 2, 100));
        assert_eq!(league.standing("c"), (900, 7, 0));
        assert_eq!(league.standing("new"), (0, 1, 40));
    }
}
