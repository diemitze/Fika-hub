use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use serde::Serialize;
use serde_json::Value;
use std::io::{Read, Write};

// Fika routes: bodiless ones answer GET, the rest want a zlib'd JSON POST, and
// every response is raw zlib with no Content-Encoding. SPT 5 also shuffles both
// directions on everything outside /launcher and /files.
// Auth is the profile id in PHPSESSID. The cert is SPT's self-signed one.

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .expect("http client")
}

fn inflate(raw: &[u8]) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    if raw[0] == 0x78 {
        let mut s = String::new();
        if ZlibDecoder::new(raw).read_to_string(&mut s).is_ok() {
            return Some(s);
        }
    }
    Some(String::from_utf8_lossy(raw).into_owned())
}

fn shuffle_index(i: usize) -> usize {
    ((1_624_453 * (417_645 + i as u64) + 1_023_920_427) % 2_396_496_269) as usize
}

/// SPT 5's body framing: a 4 byte length and the payload, permuted.
fn shuffle(payload: &[u8]) -> Vec<u8> {
    let mut frame = (payload.len() as u32).to_le_bytes().to_vec();
    frame.extend_from_slice(payload);
    let offset = frame.len() % 2731;
    for i in (1..frame.len()).rev() {
        frame.swap(i, shuffle_index(i + offset) % i);
    }
    frame
}

/// Undoes `shuffle`. Responses carry padding after the payload, which the length cuts off.
fn unshuffle(mut frame: Vec<u8>) -> Option<Vec<u8>> {
    let offset = frame.len() % 2731;
    for i in 1..frame.len() {
        frame.swap(i, shuffle_index(i + offset) % i);
    }
    let len = u32::from_le_bytes(frame.get(..4)?.try_into().ok()?) as usize;
    Some(frame.get(4..len.checked_add(4)?)?.to_vec())
}

pub async fn call(http: &reqwest::Client, url: String, session: &str, body: Option<&str>, shuffled: bool) -> Option<Value> {
    let req = match body {
        None => http.get(url),
        Some(json) => {
            let mut enc = ZlibEncoder::new(Vec::new(), flate2::Compression::default());
            enc.write_all(json.as_bytes()).ok()?;
            let mut packed = enc.finish().ok()?;
            if shuffled {
                packed = shuffle(&packed);
            }
            http.post(url).header("Content-Type", "application/json").body(packed)
        }
    };
    let res = req.header("Cookie", format!("PHPSESSID={session}")).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let mut bytes = res.bytes().await.ok()?.to_vec();
    if shuffled {
        bytes = unshuffle(bytes)?;
    }
    serde_json::from_str(&inflate(&bytes)?).ok()
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub nickname: String,
    pub level: i64,
    pub activity: i64,
    pub since: i64,
    pub location: Option<String>,
    pub side: i64,
    pub started: bool,
    pub match_id: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Raid {
    pub id: String,
    pub host: String,
    pub location: String,
    pub side: i64,
    pub status: i64,
    pub players: i64,
    pub headless: bool,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Lobby {
    pub online: bool,
    pub version: Option<String>,
    pub players: Vec<Player>,
    pub raids: Vec<Raid>,
}

impl Lobby {
    /// Two raids can run on the same map, so the map only decides when the raid id is unknown.
    pub fn is_in(&self, p: &Player, r: &Raid) -> bool {
        if p.activity != 1 {
            return false;
        }
        if !p.match_id.is_empty() && self.raids.iter().any(|x| x.id == p.match_id) {
            return r.id == p.match_id;
        }
        p.location.as_deref().is_some_and(|l| l.eq_ignore_ascii_case(&r.location))
    }
}

fn is_headless_name(s: &str) -> bool {
    s.to_lowercase().starts_with("headless_")
}

pub async fn lobby(http: &reqwest::Client, base: &str, session: &str, shuffled: bool) -> Lobby {
    let (presence, raids, version) = tokio::join!(
        call(http, format!("{base}/fika/presence/get"), session, None, shuffled),
        call(http, format!("{base}/fika/location/raids"), session, Some("{}"), shuffled),
        call(http, format!("{base}/fika/client/check/version"), session, None, shuffled),
    );

    let online = presence.is_some() || raids.is_some() || version.is_some();
    let str_of = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let int_of = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_i64()).unwrap_or(0);

    // The headless is a real Fika client, so it shows up in presence and in every
    // raid it hosts. It is infrastructure, not a player, so it never counts.
    let players = presence
        .as_ref()
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|p| !is_headless_name(&str_of(p, "nickname")))
                .map(|p| Player {
                    nickname: str_of(p, "nickname"),
                    level: int_of(p, "level"),
                    activity: int_of(p, "activity"),
                    since: int_of(p, "activityStartedTimestamp"),
                    location: p
                        .get("raidInformation")
                        .and_then(|r| r.get("location"))
                        .and_then(|l| l.as_str())
                        .map(String::from),
                    side: p.get("raidInformation").map_or(0, |r| int_of(r, "side")),
                    started: p
                        .get("raidInformation")
                        .and_then(|r| r.get("started"))
                        .and_then(|b| b.as_bool())
                        .unwrap_or(false),
                    match_id: p.get("raidInformation").map(|r| str_of(r, "matchId")).unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();

    let raids = raids
        .as_ref()
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|r| {
                    let headless = r.get("isHeadless").and_then(|b| b.as_bool()).unwrap_or(false);
                    // same correction Fika's own matchmaker list applies
                    let players = (int_of(r, "playerCount") - headless as i64).max(0);
                    let requester = str_of(r, "headlessRequesterNickname");
                    Raid {
                        id: str_of(r, "serverId"),
                        host: if headless && !requester.is_empty() {
                            requester
                        } else {
                            str_of(r, "hostUsername")
                        },
                        location: str_of(r, "location"),
                        side: int_of(r, "side"),
                        status: int_of(r, "status"),
                        players,
                        headless,
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    Lobby {
        online,
        version: version
            .as_ref()
            .and_then(|v| v.get("version"))
            .and_then(|v| v.as_str())
            .map(String::from),
        players,
        raids,
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModPage {
    pub name: String,
    pub home_page: String,
    pub description: String,
}

/// The pages mods register with the server, same list the SPT launcher shows.
pub async fn mod_pages(http: &reqwest::Client, base: &str) -> Option<Vec<ModPage>> {
    let v = call(http, format!("{base}/launcher/v2/mod-pages"), "", None, false).await?;
    let str_of = |p: &Value, k: &str| p.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    Some(
        v.get("Response")
            .or_else(|| v.get("response"))?
            .as_array()?
            .iter()
            .map(|p| ModPage {
                name: str_of(p, "name"),
                home_page: str_of(p, "homePage"),
                description: str_of(p, "description"),
            })
            .collect(),
    )
}
