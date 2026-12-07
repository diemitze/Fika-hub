use crate::profiles::{counters, read, Profile};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Serialize, Default)]
pub struct Row {
    pub label: String,
    pub value: String,
}

#[derive(Serialize, Default)]
pub struct Group {
    pub title: String,
    pub rows: Vec<Row>,
}

#[derive(Serialize, Default)]
pub struct Bar {
    pub label: String,
    pub value: f64,
    pub text: String,
}

/// Everything the stats window shows, read from one profile file.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub profile: Profile,
    pub survivor_class: String,
    pub registered: i64,
    pub killed: i64,
    pub other_exits: i64,
    pub avg_life_secs: i64,
    pub groups: Vec<Group>,
    pub weapons: Vec<Bar>,
    pub targets: Vec<Bar>,
    pub damage_taken: Vec<Bar>,
    pub skills: Vec<Bar>,
    pub gear: Vec<Gear>,
    pub stash_value: i64,
    pub gear_value: i64,
    pub quests: Quests,
    pub achievements: Achievements,
    pub favourite: Favourite,
    pub last_raid: Vec<Kill>,
    pub raid_history: Vec<Value>,
}

#[derive(Serialize, Default)]
pub struct Gear {
    pub slot: String,
    pub name: String,
    pub value: i64,
    pub icon: Option<String>,
}

#[derive(Serialize, Default)]
pub struct Quests {
    pub done: i64,
    pub active: i64,
    pub failed: i64,
}

#[derive(Serialize, Default)]
pub struct Unlocked {
    pub name: String,
    pub rarity: String,
    pub when: i64,
}

#[derive(Serialize, Default)]
pub struct Achievements {
    pub unlocked: i64,
    pub total: i64,
    pub recent: Vec<Unlocked>,
}

#[derive(Serialize, Default)]
pub struct Favourite {
    pub category: String,
    pub kills: i64,
    pub mastery: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Kill {
    pub name: String,
    pub side: String,
    pub role: String,
    pub level: i64,
    pub weapon: String,
    pub distance: f64,
    pub body_part: String,
    pub map: String,
}

/// Names, prices and achievement data from the server's database, read once per install.
struct Db {
    root: PathBuf,
    names: Value,
    prices: HashMap<String, i64>,
    rarity: HashMap<String, String>,
}

static DB: Mutex<Option<Arc<Db>>> = Mutex::new(None);

fn load(root: &Path, rel: &str) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(root.join("SPT_Data").join("database").join(rel)).ok()?).ok()
}

fn db(root: &Path) -> Arc<Db> {
    let mut g = DB.lock().unwrap();
    if let Some(d) = g.as_ref().filter(|d| d.root == root) {
        return d.clone();
    }
    let prices = load(root, "templates/handbook.json")
        .and_then(|h| h.get("Items").and_then(|i| i.as_array().cloned()))
        .map(|items| {
            items
                .iter()
                .filter_map(|i| Some((i.get("Id")?.as_str()?.to_string(), i.get("Price")?.as_i64()?)))
                .collect()
        })
        .unwrap_or_default();
    let mut rarity = HashMap::new();
    for file in ["templates/achievements.json", "templates/customAchievements.json"] {
        for a in load(root, file).and_then(|v| v.as_array().cloned()).unwrap_or_default() {
            if let Some(id) = a.get("id").and_then(|v| v.as_str()) {
                rarity.insert(
                    id.to_string(),
                    a.get("rarity").and_then(|v| v.as_str()).unwrap_or("Common").to_string(),
                );
            }
        }
    }
    let d = Arc::new(Db {
        root: root.to_path_buf(),
        names: load(root, "locales/global/en.json").unwrap_or_default(),
        prices,
        rarity,
    });
    *g = Some(d.clone());
    d
}

impl Db {
    fn name(&self, key: &str) -> Option<String> {
        self.names.get(key).and_then(|v| v.as_str()).map(String::from)
    }
    fn item(&self, tpl: &str) -> String {
        self.name(&format!("{tpl} ShortName"))
            .or_else(|| self.name(&format!("{tpl} Name")))
            .unwrap_or_else(|| "Modded item".into())
    }
}

fn icon_dir() -> PathBuf {
    crate::settings::data_dir().join("icons")
}

/// Item pictures from tarkov.dev, cached on disk; only template ids are sent.
fn icons(web: &reqwest::Client, tpls: &[String]) -> HashMap<String, String> {
    use base64::Engine;
    let dir = icon_dir();
    let _ = std::fs::create_dir_all(&dir);
    let week = std::time::Duration::from_secs(7 * 86400);
    let valid = |t: &str| t.len() == 24 && t.chars().all(|c| c.is_ascii_hexdigit());
    let mut todo = vec![];
    for t in tpls.iter().filter(|t| valid(t)) {
        let miss = dir.join(format!("{t}.none"));
        let fresh = std::fs::metadata(&miss)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|e| e < week);
        if !dir.join(format!("{t}.webp")).exists() && !fresh {
            todo.push(t.clone());
        }
    }
    if !todo.is_empty() {
        tauri::async_runtime::block_on(async {
            let tasks: Vec<_> = todo
                .iter()
                .map(|t| {
                    let (web, t, dir) = (web.clone(), t.clone(), dir.clone());
                    tauri::async_runtime::spawn(async move {
                        let url = format!("https://assets.tarkov.dev/{t}-512.webp");
                        let mut missing = false;
                        let body = match web.get(url).timeout(std::time::Duration::from_secs(6)).send().await {
                            Ok(r) if r.status().is_success() => r.bytes().await.ok(),
                            Ok(r) => {
                                missing = r.status().as_u16() == 404;
                                None
                            }
                            _ => None,
                        };
                        match body.filter(|b| b.len() > 12 && b.len() < 400_000 && &b[..4] == b"RIFF") {
                            Some(b) => {
                                let _ = std::fs::write(dir.join(format!("{t}.webp")), b);
                            }
                            // only a real 404 is remembered, a timeout or offline start is retried next time
                            None if missing => {
                                let _ = std::fs::write(dir.join(format!("{t}.none")), b"");
                            }
                            None => {}
                        }
                    })
                })
                .collect();
            for t in tasks {
                let _ = t.await;
            }
        });
    }
    let mut out = HashMap::new();
    for t in tpls.iter().filter(|t| valid(t)) {
        if let Ok(b) = std::fs::read(dir.join(format!("{t}.webp"))) {
            out.insert(
                t.clone(),
                format!("data:image/webp;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)),
            );
        }
    }
    out
}

fn grouped(n: i64) -> String {
    let digits = n.abs().to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    if n < 0 {
        format!("-{out}")
    } else {
        out
    }
}

fn nice_name(raw: &str) -> String {
    let mut out = String::new();
    for (i, ch) in raw.chars().enumerate() {
        if i > 0 && ch.is_uppercase() {
            out.push(' ');
        }
        out.push(ch);
    }
    out
}

pub fn detail(host: &Path, id: &str, web: &reqwest::Client) -> Option<Detail> {
    let path = crate::install::profiles_dir(host)?.join(format!("{id}.json"));
    let mut profile = read(&path)?;
    let root: Value = serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(&path).ok()?)).ok()?;
    let pmc = root.pointer("/characters/pmc");
    let c = counters(pmc);
    let k = |key: &str| *c.get(key).unwrap_or(&0);
    let row = |label: &str, v: i64| Row {
        label: label.into(),
        value: grouped(v),
    };
    let text_row = |label: &str, v: String| Row {
        label: label.into(),
        value: v,
    };

    let eft = pmc.and_then(|p| p.pointer("/Stats/Eft"));
    let survivor_class = eft
        .and_then(|e| e.get("SurvivorClass"))
        .and_then(|v| v.as_str())
        .filter(|v| *v != "Unknown")
        .unwrap_or("")
        .to_string();
    let registered = pmc
        .and_then(|p| p.pointer("/Info/RegistrationDate"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let killed = k("ExitStatus/Killed/Pmc");
    let other_exits = (profile.raids - profile.survived - killed).max(0);
    let avg_life = if profile.raids > 0 { k("LifeTime/Pmc") / profile.raids } else { 0 };

    let shots = k("AmmoUsed");
    let hit_rate = if shots > 0 {
        format!("{}%", k("AmmoReached") * 100 / shots)
    } else {
        "-".into()
    };
    let hs_rate = if profile.kills > 0 {
        format!("{}%", profile.headshots * 100 / profile.kills)
    } else {
        "-".into()
    };
    let combat = Group {
        title: "Combat".into(),
        rows: vec![
            row("Headshots", profile.headshots),
            text_row("Headshot rate", hs_rate),
            row("Shots fired", shots),
            text_row("Hit rate", hit_rate),
            text_row("Longest shot", format!("{:.1} m", k("LongestShot") as f64 / 100.0)),
            text_row("Longest kill", format!("{:.1} m", k("LongestKillShot") as f64 / 100.0)),
            row("Best kill streak", k("LongestKillStreak")),
            row("Damage dealt", k("CombatDamage")),
            row("Absorbed by armor", k("CauseArmorDamage")),
        ],
    };
    let health = Group {
        title: "Health".into(),
        rows: vec![
            row("Blood lost", k("BloodLoss")),
            row("Limbs lost", k("BodyPartsDestroyed")),
            row("HP healed", k("Heal")),
            row("Fractures", k("Fractures")),
            row("Concussions", k("Contusions")),
            row("Exhaustions", k("Exhaustions")),
            row("Medicine used", k("Medicines")),
            row("Food and drinks", k("UsedFoods") + k("UsedDrinks")),
        ],
    };
    let looting = Group {
        title: "Looting".into(),
        rows: vec![
            text_row("Distance travelled", format!("{:.1} km", k("Pedometer") as f64 / 1000.0)),
            row("Bodies looted", profile.bodies_looted),
            row("Safes opened", k("SafeLooted")),
            row("Weapons found", k("Weapons")),
            row("Ammo found", k("Ammunitions")),
            row("Mods found", k("Mods")),
            row("Keys found", k("Keys")),
            row("Roubles found", k("Money/RUB")),
            row("Dollars found", k("Money/USD")),
            row("Euros found", k("Money/EUR")),
        ],
    };
    let experience = Group {
        title: "Experience".into(),
        rows: vec![
            row("From kills", k("ExpKill")),
            row("From looting", k("ExpLooting")),
            row("From healing", k("Exp/ExpHeal")),
            row("From raid exits", k("Exp/ExpExitStatus")),
        ],
    };

    let bar = |label: &str, v: i64| Bar {
        label: label.into(),
        value: v as f64,
        text: grouped(v),
    };
    let mut weapons = vec![
        bar("Assault rifle", k("KilledWithAssaultRifle")),
        bar("SMG", k("KilledWithSmg")),
        bar("Sniper rifle", k("KilledWithSniperRifle")),
        bar("Shotgun", k("KilledWithShotgun")),
        bar("Marksman rifle", k("KilledWithMarksmanRifle")),
        bar("Pistol", k("KilledWithPistol")),
        bar("Grenade", k("KilledWithThrowWeapon")),
        bar("Machine gun", k("KilledWithMachineGun")),
        bar("Carbine", k("KilledWithAssaultCarbine")),
        bar("Knife", k("KilledWithKnife")),
    ];
    weapons.retain(|b| b.value > 0.0);
    weapons.sort_by(|a, b| b.value.total_cmp(&a.value));

    let mut targets = vec![
        bar("Scavs", k("KilledSavage")),
        bar("USEC", k("KilledUsec")),
        bar("BEAR", k("KilledBear")),
        bar("Bosses", profile.boss_kills),
    ];
    targets.retain(|b| b.value > 0.0);

    let parts = [
        ("Head", "Head"),
        ("Chest", "Chest"),
        ("Stomach", "Stomach"),
        ("Left arm", "LeftArm"),
        ("Right arm", "RightArm"),
        ("Left leg", "LeftLeg"),
        ("Right leg", "RightLeg"),
    ];
    let damage_taken: Vec<Bar> = parts
        .iter()
        .map(|(label, key)| bar(label, k(&format!("BodyPartDamage/{key}"))))
        .collect();

    let mut skills: Vec<(String, f64)> = pmc
        .and_then(|p| p.pointer("/Skills/Common"))
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| Some((s.get("Id")?.as_str()?.to_string(), s.get("Progress")?.as_f64()?)))
                .collect()
        })
        .unwrap_or_default();
    skills.sort_by(|a, b| b.1.total_cmp(&a.1));
    let skills = skills
        .into_iter()
        .take(6)
        .filter(|(_, p)| *p >= 100.0)
        .map(|(id, p)| Bar {
            label: nice_name(&id),
            value: p.min(5100.0),
            text: if p >= 5100.0 {
                "Max".into()
            } else {
                format!("Lv {}", (p / 100.0).floor() as i64)
            },
        })
        .collect();

    let root = crate::install::spt_root(host)?;
    let db = db(&root);
    let nick = profile.nickname.clone();

    // stash and gear value: every item counts once, under whichever root it sits in
    let items = pmc
        .and_then(|p| p.pointer("/Inventory/items"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let stash_id = pmc
        .and_then(|p| p.pointer("/Inventory/stash"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let equip_id = pmc
        .and_then(|p| p.pointer("/Inventory/equipment"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let parent: HashMap<String, String> = items
        .iter()
        .filter_map(|i| Some((i.get("_id")?.as_str()?.to_string(), i.get("parentId")?.as_str()?.to_string())))
        .collect();
    // the slot a gear item belongs to, so each tile can show what it carries
    let top_of = |start: &str| -> Option<(String, bool)> {
        let mut id = start.to_string();
        for _ in 0..40 {
            let p = parent.get(&id)?.clone();
            if p == equip_id {
                return Some((id, true));
            }
            if p == stash_id {
                return Some((id, false));
            }
            id = p;
        }
        None
    };
    let (mut stash_value, mut gear_value) = (0i64, 0i64);
    let mut slot_value: HashMap<String, i64> = HashMap::new();
    for it in &items {
        let (Some(iid), Some(tpl)) = (it.get("_id").and_then(|v| v.as_str()), it.get("_tpl").and_then(|v| v.as_str())) else {
            continue;
        };
        let Some((top, is_gear)) = top_of(iid) else { continue };
        let count = it.pointer("/upd/StackObjectsCount").and_then(|v| v.as_i64()).unwrap_or(1).max(1);
        let v = db.prices.get(tpl).copied().unwrap_or(0) * count;
        if is_gear {
            gear_value += v;
            *slot_value.entry(top).or_default() += v;
        } else {
            stash_value += v;
        }
    }

    let order = [
        "Headwear",
        "Earpiece",
        "FaceCover",
        "Eyewear",
        "ArmorVest",
        "TacticalVest",
        "Backpack",
        "FirstPrimaryWeapon",
        "SecondPrimaryWeapon",
        "Holster",
        "Scabbard",
    ];
    let mut gear: Vec<Gear> = vec![];
    let mut tpls = vec![];
    for slot in order {
        let Some(it) = items.iter().find(|i| {
            i.get("parentId").and_then(|v| v.as_str()) == Some(equip_id) && i.get("slotId").and_then(|v| v.as_str()) == Some(slot)
        }) else {
            continue;
        };
        let tpl = it.get("_tpl").and_then(|v| v.as_str()).unwrap_or("");
        let iid = it.get("_id").and_then(|v| v.as_str()).unwrap_or("");
        tpls.push(tpl.to_string());
        gear.push(Gear {
            slot: slot.into(),
            name: db.item(tpl),
            value: slot_value.get(iid).copied().unwrap_or(0),
            icon: Some(tpl.to_string()),
        });
    }
    let pics = icons(web, &tpls);
    for g in &mut gear {
        g.icon = g.icon.take().and_then(|t| pics.get(&t).cloned());
    }

    let quest_list = pmc
        .and_then(|p| p.get("Quests"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let status = |s: &[i64]| {
        quest_list
            .iter()
            .filter(|q| q.get("status").and_then(|v| v.as_i64()).is_some_and(|v| s.contains(&v)))
            .count() as i64
    };
    let quests = Quests {
        done: status(&[4]),
        active: status(&[2, 3]),
        failed: status(&[5, 6, 7]),
    };

    let mut won: Vec<(String, i64)> = pmc
        .and_then(|p| p.get("Achievements"))
        .and_then(|v| v.as_object())
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0))).collect())
        .unwrap_or_default();
    won.sort_by_key(|(_, t)| std::cmp::Reverse(*t));
    let achievements = Achievements {
        unlocked: won.iter().filter(|(id, _)| db.rarity.contains_key(id)).count() as i64,
        total: db.rarity.len() as i64,
        recent: won
            .iter()
            .filter(|(id, _)| db.rarity.contains_key(id))
            .filter_map(|(id, when)| {
                Some(Unlocked {
                    name: db.name(&format!("{id} name"))?,
                    rarity: db.rarity.get(id).cloned().unwrap_or_else(|| "Common".into()),
                    when: *when,
                })
            })
            .take(6)
            .collect(),
    };

    let mastery = pmc
        .and_then(|p| p.pointer("/Skills/Mastering"))
        .and_then(|v| v.as_array())
        .and_then(|a| {
            a.iter()
                .filter_map(|m| Some((m.get("Id")?.as_str()?, m.get("Progress")?.as_f64()?)))
                .max_by(|a, b| a.1.total_cmp(&b.1))
        })
        .map(|(id, _)| id.to_string())
        .unwrap_or_default();
    let favourite = Favourite {
        category: weapons.first().map(|b| b.label.clone()).unwrap_or_default(),
        kills: weapons.first().map(|b| b.value as i64).unwrap_or(0),
        mastery,
    };

    let last_raid: Vec<Kill> = eft
        .and_then(|e| e.get("Victims"))
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .map(|v| {
                    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let weapon = s("Weapon");
                    Kill {
                        name: s("Name"),
                        side: s("Side"),
                        role: s("Role"),
                        level: v.get("Level").and_then(|x| x.as_i64()).unwrap_or(0),
                        weapon: db
                            .name(&weapon)
                            .unwrap_or_else(|| weapon.split(' ').next().map(|t| db.item(t)).unwrap_or_default()),
                        distance: v.get("Distance").and_then(|x| x.as_f64()).unwrap_or(0.0),
                        body_part: s("BodyPart"),
                        map: s("Location"),
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let raid_history: Vec<Value> = crate::raids::read(500)
        .into_iter()
        .rev()
        .filter_map(|r| {
            let me = r
                .get("players")?
                .as_array()?
                .iter()
                .find(|p| p.get("name").and_then(|n| n.as_str()) == Some(nick.as_str()))?
                .clone();
            Some(serde_json::json!({
                "start": r.get("start"), "end": r.get("end"), "map": r.get("map"),
                "outcome": me.get("outcome"), "kills": me.get("kills"), "xp": me.get("xp"), "why": r.get("why"),
            }))
        })
        .take(10)
        .collect();

    let in_game = eft.and_then(|e| e.get("TotalInGameTime")).and_then(|v| v.as_i64()).unwrap_or(0);
    profile.lifetime_secs = profile.lifetime_secs.max(in_game);
    Some(Detail {
        profile,
        survivor_class,
        registered,
        killed,
        other_exits,
        avg_life_secs: avg_life,
        groups: vec![combat, health, looting, experience],
        weapons,
        targets,
        damage_taken,
        skills,
        gear,
        stash_value,
        gear_value,
        quests,
        achievements,
        favourite,
        last_raid,
        raid_history,
    })
}
