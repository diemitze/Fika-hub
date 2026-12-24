#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod art;
mod backups;
mod configs;
mod diagnostics;
mod escapes;
mod fika;
mod health;
mod history;
mod install;
mod instance;
mod logs;
mod notify;
mod procs;
mod profile_detail;
mod profiles;
mod raids;
mod schedule;
mod settings;
mod snapshots;
mod story;
mod ui_state;

use serde::Serialize;
use settings::Settings;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

pub struct Core {
    pub settings: Mutex<Settings>,
    pub logs: Arc<logs::Logs>,
    pub stack: procs::Stack,
    pub http: reqwest::Client,
    /// verifies certs, unlike `http` which talks to SPT's self-signed server
    pub web: reqwest::Client,
    pub sched: schedule::State,
}

type Ctx<'a> = State<'a, Arc<Core>>;

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

/// The launcher normally lives inside the host install; a saved folder covers
/// running it from anywhere else.
pub fn host_dir(s: &Settings) -> Option<PathBuf> {
    if let Some(d) = exe_dir().filter(|d| install::host_problem(d).is_none()) {
        return Some(d);
    }
    s.host_dir
        .as_ref()
        .map(PathBuf::from)
        .filter(|d| install::host_problem(d).is_none())
}

/// A separate headless folder wins, then the server install, then wherever the launcher sits.
pub fn headless_dir(s: &Settings) -> Option<PathBuf> {
    // never the game folder, or "start headless" opens the player's own client
    let game = s.player_dir.as_deref().map(|p| install::norm(Path::new(p)));
    let ok = |d: &PathBuf| install::headless_problem(d).is_none() && Some(install::norm(d)) != game;
    s.headless_dir
        .as_ref()
        .map(PathBuf::from)
        .filter(ok)
        .or_else(|| host_dir(s).filter(ok))
        .or_else(|| exe_dir().filter(ok))
}

/// Where the game or headless connects. A saved address only applies to the modes
/// that don't start the server on this PC.
pub fn game_addr(s: &Settings, mode: &str) -> String {
    let port = host_dir(s).as_deref().map(install::server_port).unwrap_or(6969);
    let saved = s.server_address.trim();
    if !remote_mode(mode) || saved.is_empty() {
        return format!("127.0.0.1:{port}");
    }
    let saved = saved
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/');
    if saved.rsplit_once(':').is_some_and(|(_, p)| p.parse::<u16>().is_ok()) {
        saved.to_string()
    } else {
        format!("{saved}:{port}")
    }
}

pub fn remote_mode(mode: &str) -> bool {
    mode == "join" || mode == "headless"
}

/// The typed-in ID is only for a server on another machine, a local one has the real profile.
pub fn headless_id(s: &Settings, mode: &str) -> Option<String> {
    let typed = s.headless_profile.trim();
    if mode == "headless" && !typed.is_empty() {
        return Some(typed.to_string());
    }
    host_dir(s).and_then(|h| profiles::headless_ids(&h).into_iter().next())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Versions {
    spt_host: Option<String>,
    spt_player: Option<String>,
    fika_host: Option<String>,
    fika_player: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boot {
    host_dir: Option<String>,
    host_from_exe: bool,
    host_problem: Option<String>,
    player_dir: Option<String>,
    player_problem: Option<String>,
    /// resolved folder, which may just be the server install
    headless_dir: Option<String>,
    headless_separate: bool,
    headless_problem: Option<String>,
    settings: Settings,
    versions: Versions,
    app_version: String,
}

fn boot_info(core: &Core) -> Boot {
    let s = core.settings.lock().unwrap().clone();
    let host = host_dir(&s);
    let host_from_exe = exe_dir().map(|d| install::host_problem(&d).is_none()).unwrap_or(false);
    let host_problem = match (&host, &s.host_dir) {
        (Some(_), _) => None,
        (None, Some(d)) => install::host_problem(Path::new(d)),
        (None, None) => Some("Pick the install that runs the SPT server.".into()),
    };
    let player = s.player_dir.as_ref().map(PathBuf::from);
    let player_problem = player.as_deref().and_then(install::player_problem);
    let headless = headless_dir(&s);
    let headless_problem = match (&headless, &s.headless_dir) {
        (Some(_), _) => None,
        (None, Some(d)) => install::headless_problem(Path::new(d)),
        (None, None) => Some("No Fika headless found. Pick its folder if it lives apart from the server.".into()),
    };
    Boot {
        versions: Versions {
            spt_host: host.as_deref().and_then(install::spt_version),
            spt_player: player.as_deref().and_then(install::spt_version),
            fika_host: headless.as_deref().or(host.as_deref()).and_then(install::fika_version),
            fika_player: player.as_deref().and_then(install::fika_version),
        },
        host_dir: host.map(|h| h.to_string_lossy().into()),
        host_from_exe,
        host_problem,
        player_dir: s.player_dir.clone(),
        player_problem,
        headless_separate: s.headless_dir.is_some(),
        headless_dir: headless.map(|h| h.to_string_lossy().into()),
        headless_problem,
        settings: s,
        app_version: env!("CARGO_PKG_VERSION").into(),
    }
}

#[tauri::command]
fn boot(core: Ctx) -> Boot {
    boot_info(&core)
}

#[tauri::command(async)]
fn set_dir(core: Ctx, kind: String, path: String) -> Result<Boot, String> {
    let p = PathBuf::from(&path);
    let problem = match kind.as_str() {
        "host" => install::host_problem(&p),
        "headless" if path.is_empty() => None,
        "headless" => install::headless_problem(&p),
        _ => install::player_problem(&p),
    };
    if let Some(e) = problem {
        return Err(e);
    }
    {
        let mut s = core.settings.lock().unwrap();
        match kind.as_str() {
            "host" => s.host_dir = Some(path),
            // empty means "same as the server install"
            "headless" => s.headless_dir = Some(path).filter(|p| !p.is_empty()),
            _ => s.player_dir = Some(path),
        }
        s.save();
    }
    bind_install(&core.settings.lock().unwrap());
    Ok(boot_info(&core))
}

#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(app
        .dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into()))
}

#[tauri::command]
fn save_settings(core: Ctx, settings: Settings) {
    let mut s = core.settings.lock().unwrap();
    // folders only change through set_dir, which validates them
    let (h, p, hl) = (s.host_dir.clone(), s.player_dir.clone(), s.headless_dir.clone());
    *s = settings;
    s.host_dir = h;
    s.player_dir = p;
    s.headless_dir = hl;
    s.save();
    drop(s);
    // refresh the Discord message so a new webhook or restart time shows up right away
    schedule::request_post(&core);
}

#[tauri::command(async)]
fn status(core: Ctx) -> procs::Status {
    procs::status(&core)
}

#[tauri::command(async)]
fn launch(core: Ctx, window: tauri::WebviewWindow, mode: String, profile: Option<String>) -> Result<(), String> {
    // procs::launch checks too, this one skips the backup and history record for a rejected launch
    if core.stack.active.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Already running.".into());
    }
    let s = core.settings.lock().unwrap().clone();
    let host = host_dir(&s);
    let player = s
        .player_dir
        .as_ref()
        .map(PathBuf::from)
        .filter(|p| install::player_problem(p).is_none());

    let local_server = mode == "full" || mode == "host";
    let wants_game = mode == "full" || mode == "join";
    if local_server && host.is_none() {
        return Err("Set the host install in Settings first.".into());
    }
    if wants_game {
        if player.is_none() {
            return Err("Set your game install in Settings first.".into());
        }
        if profile.as_deref().unwrap_or("").is_empty() {
            return Err("Pick who you're playing as.".into());
        }
    }
    let headless = headless_dir(&s);
    let headless_id = headless_id(&s, &mode).filter(|_| headless.is_some());
    if mode == "headless" {
        if headless.is_none() {
            return Err("Set the headless install in Settings first.".into());
        }
        if headless_id.is_none() {
            return Err("Enter the headless profile ID in Settings first.".into());
        }
    }
    let port = host.as_deref().map(install::server_port).unwrap_or(6969);
    let addr = game_addr(&s, &mode);
    if local_server && s.backup_on_launch {
        if let Some(h) = host.as_deref() {
            match backups::create(h, "launch", s.backup_recent) {
                Ok(Some(_)) => core.logs.push_line(logs::SERVER, "[Fika Hub] Profiles backed up.".into()),
                Ok(None) => {}
                Err(e) => core.logs.push_line(logs::SERVER, format!("[Fika Hub] Profile backup failed: {e}")),
            }
        }
    }
    history::record(
        "launch",
        serde_json::json!({
            "mode": mode,
            "spt": host.as_deref().and_then(install::spt_version),
            "fika": host.as_deref().and_then(install::fika_version),
            "gameSpt": player.as_deref().and_then(install::spt_version),
            "gameFika": player.as_deref().and_then(install::fika_version),
            "profile": profile.as_deref().and_then(|id| host.as_deref().and_then(|h| profiles::list(h).into_iter().find(|p| p.id == id)).map(|p| p.nickname)),
        }),
    );

    {
        let mut st = core.settings.lock().unwrap();
        st.launch_mode = mode.clone();
        if profile.is_some() {
            st.last_profile = profile.clone();
        }
        st.save();
    }
    procs::launch(
        core.inner().clone(),
        procs::LaunchPlan {
            mode,
            host,
            player,
            headless,
            profile,
            headless_id,
            port,
            addr,
        },
    )?;
    if s.minimize_on_launch {
        let _ = window.minimize();
    }
    Ok(())
}

#[tauri::command]
async fn stop(core: Ctx<'_>) -> Result<(), String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || procs::stop_all(&c, "user"))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn start_game(core: Ctx, profile: String) -> Result<(), String> {
    let s = core.settings.lock().unwrap().clone();
    let player = s
        .player_dir
        .as_ref()
        .map(PathBuf::from)
        .ok_or("Set your game install in Settings first.")?;
    let addr = game_addr(&s, &core.stack.mode.lock().unwrap());
    if !core.stack.active.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Start the stack first.".into());
    }
    if procs::game_running(&core) {
        return Err("The game is already running.".into());
    }
    procs::start_game(core.inner(), procs::current_gen(&core), &player, &profile, &addr)
}

#[tauri::command]
async fn restart_headless(core: Ctx<'_>) -> Result<(), String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || procs::restart_headless(&c))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn restart_server(core: Ctx<'_>) -> Result<(), String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || procs::restart_server(&c, "user"))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    lan_ip: Option<String>,
    port: u16,
    bind_ip: Option<String>,
    backend_ip: Option<String>,
    game_addr: String,
}

#[tauri::command]
fn connection_info(core: Ctx) -> Connection {
    let s = core.settings.lock().unwrap().clone();
    let host = host_dir(&s);
    let (bind_ip, backend_ip) = host.as_deref().map(install::server_bind).unwrap_or((None, None));
    Connection {
        lan_ip: install::lan_ip().map(|i| i.to_string()),
        port: host.as_deref().map(install::server_port).unwrap_or(6969),
        bind_ip,
        backend_ip,
        game_addr: game_addr(&s, "join"),
    }
}

#[tauri::command]
async fn check_reach(addr: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || install::reachable(&addr, std::time::Duration::from_secs(3)))
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn stop_headless(core: Ctx<'_>) -> Result<(), String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || procs::stop_headless(&c))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn start_headless(core: Ctx) -> Result<(), String> {
    procs::start_headless(core.inner())
}

#[tauri::command(async)]
fn history(limit: usize) -> Vec<serde_json::Value> {
    history::read(limit.min(5000))
}

#[tauri::command(async)]
fn history_clear(keep_from: Option<u64>) {
    history::clear(keep_from)
}

#[tauri::command(async)]
fn raids_list(limit: usize) -> serde_json::Value {
    serde_json::json!({ "done": raids::read(limit.min(500)), "live": raids::live() })
}

#[tauri::command(async)]
fn raids_clear() {
    raids::clear()
}

#[tauri::command]
async fn export_diagnostics(core: Ctx<'_>, app: tauri::AppHandle) -> Result<bool, String> {
    let stamp = history::now();
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(format!("fika-hub-diagnostics-{stamp}.zip"))
        .add_filter("Zip", &["zip"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || diagnostics::build(&c, &path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(true)
}

#[tauri::command]
async fn health_check(core: Ctx<'_>, mode: String, profile: Option<String>) -> Result<Vec<health::Check>, String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || health::run(&c, &mode, profile.as_deref()))
        .await
        .map_err(|e| e.to_string())
}

fn host_or_err(core: &Core) -> Result<PathBuf, String> {
    host_dir(&core.settings.lock().unwrap()).ok_or_else(|| "Set the host install first.".to_string())
}

#[tauri::command]
async fn backup_list(core: Ctx<'_>) -> Result<Vec<backups::Backup>, String> {
    let host = host_dir(&core.settings.lock().unwrap());
    tauri::async_runtime::spawn_blocking(move || backups::list_all(host.as_deref()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn backup_create(core: Ctx) -> Result<Option<backups::Backup>, String> {
    let recent = core.settings.lock().unwrap().backup_recent;
    backups::create(&host_or_err(&core)?, "manual", recent)
}

#[tauri::command]
async fn backup_restore(core: Ctx<'_>, source: String, id: String, profiles: Vec<String>) -> Result<usize, String> {
    let host = host_or_err(&core)?;
    if install::port_listening(install::server_port(&host)) {
        return Err("Stop the server first. It keeps profiles in memory and would write them straight back over the backup.".into());
    }
    let recent = core.settings.lock().unwrap().backup_recent;
    let n = tauri::async_runtime::spawn_blocking(move || backups::restore(&host, &source, &id, &profiles, recent))
        .await
        .map_err(|e| e.to_string())??;
    history::record("profile_restore", serde_json::json!({ "count": n }));
    Ok(n)
}

#[tauri::command]
fn backup_delete(id: String) -> Result<(), String> {
    backups::delete(&id)
}

#[tauri::command]
fn backup_open() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(backups::open_dir())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command(async)]
fn snapshot_list(root: String) -> Vec<snapshots::Snapshot> {
    snapshots::list(&root)
}

#[tauri::command]
async fn snapshot_create(core: Ctx<'_>, root: String, name: String) -> Result<snapshots::Snapshot, String> {
    let path = config_root(&core, &root)?;
    tauri::async_runtime::spawn_blocking(move || snapshots::create(&root, &path, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn snapshot_compare(core: Ctx<'_>, root: String, id: String) -> Result<Vec<snapshots::Change>, String> {
    let path = config_root(&core, &root)?;
    tauri::async_runtime::spawn_blocking(move || snapshots::compare(&root, &id, &path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn snapshot_read(root: String, id: String, rel: String) -> Result<String, String> {
    snapshots::read_file(&root, &id, &rel)
}

#[tauri::command(async)]
fn snapshot_restore(core: Ctx, root: String, id: String, only: Option<Vec<String>>) -> Result<usize, String> {
    let path = config_root(&core, &root)?;
    snapshots::restore(&root, &id, &path, only)
}

#[tauri::command]
fn snapshot_delete(root: String, id: String) -> Result<(), String> {
    snapshots::delete(&root, &id)
}

#[tauri::command(async)]
fn config_backups(core: Ctx, root: String, rel: String) -> Result<Vec<snapshots::FileBackup>, String> {
    let r = config_root(&core, &root)?;
    Ok(snapshots::file_backups(&configs::resolve(&r, &rel)?))
}

#[tauri::command(async)]
fn config_backup_read(core: Ctx, root: String, rel: String, name: String) -> Result<String, String> {
    let r = config_root(&core, &root)?;
    snapshots::read_file_backup(&configs::resolve(&r, &rel)?, &name)
}

#[tauri::command]
fn next_restart(core: Ctx) -> u64 {
    core.sched.next_restart.load(std::sync::atomic::Ordering::SeqCst)
}

#[tauri::command]
async fn discord_test(core: Ctx<'_>) -> Result<(), String> {
    let c = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || schedule::post_status(&c))
        .await
        .map_err(|e| e.to_string())?
}

/// Same as the SPT launcher's "Clean temp files": EFT's own cache under %LOCALAPPDATA%\Temp.
#[tauri::command(async)]
fn clear_cache(core: Ctx) -> Result<String, String> {
    if procs::game_running(&core) {
        return Err("Close the game first.".into());
    }
    let root = std::env::var_os("LOCALAPPDATA")
        .map(|p| {
            std::path::PathBuf::from(p)
                .join("Temp")
                .join("Battlestate Games")
                .join("EscapeFromTarkov")
        })
        .ok_or("Can't find the temp folder.")?;
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Ok("Nothing to clear.".into());
    };
    let (mut freed, mut failed) = (0u64, 0usize);
    for e in entries.flatten() {
        let p = e.path();
        let size = walk_size(&p);
        let ok = if p.is_dir() {
            std::fs::remove_dir_all(&p)
        } else {
            std::fs::remove_file(&p)
        }
        .is_ok();
        if ok {
            freed += size;
        } else {
            failed += 1;
        }
    }
    let mb = freed as f64 / 1_048_576.0;
    Ok(if failed > 0 {
        format!("Cleared {mb:.1} MB, {failed} item(s) were in use and kept.")
    } else {
        format!("Cleared {mb:.1} MB.")
    })
}

fn walk_size(p: &std::path::Path) -> u64 {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => std::fs::read_dir(p)
            .map(|d| d.flatten().map(|e| walk_size(&e.path())).sum())
            .unwrap_or(0),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

#[tauri::command]
fn notify_test() {
    notify::test();
}

#[tauri::command(async)]
fn escape_list() -> Vec<escapes::Escape> {
    escapes::list()
}

#[tauri::command(async)]
fn escapes_seen() {
    escapes::mark_shown();
}

#[tauri::command(async)]
fn list_profiles(core: Ctx) -> Vec<profiles::Profile> {
    let s = core.settings.lock().unwrap().clone();
    host_dir(&s).map(|h| profiles::list(&h)).unwrap_or_default()
}

#[tauri::command]
async fn profile_stats(core: Ctx<'_>, id: String) -> Result<profile_detail::Detail, String> {
    let s = core.settings.lock().unwrap().clone();
    let host = host_dir(&s).ok_or("No server folder set.")?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Bad profile id.".into());
    }
    tauri::async_runtime::spawn_blocking(move || profile_detail::detail(&host, &id))
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "That profile couldn't be read.".into())
}

#[tauri::command]
async fn lobby(core: Ctx<'_>, session: Option<String>) -> Result<fika::Lobby, String> {
    let s = core.settings.lock().unwrap().clone();
    let mode = s.launch_mode.as_str();
    let host = host_dir(&s);
    let remote = remote_mode(mode) && !s.server_address.trim().is_empty();
    if !remote && !host.as_deref().is_some_and(|h| install::port_listening(install::server_port(h))) {
        return Ok(fika::Lobby::default());
    }
    // a remote server's version can't be read here, but the install that joins it has to match
    let version_of = if remote {
        [s.player_dir.as_ref().map(PathBuf::from), headless_dir(&s), host]
            .into_iter()
            .flatten()
            .find(|d| install::spt_version(d).is_some())
    } else {
        host
    };
    let session = session
        .filter(|x| !x.is_empty() && mode != "headless")
        .or_else(|| headless_id(&s, mode))
        .unwrap_or_default();
    let shuffled = version_of.as_deref().is_some_and(install::shuffles_bodies);
    Ok(fika::lobby(&core.http, &server_base(&s), &session, shuffled).await)
}

#[tauri::command]
async fn map_art(core: Ctx<'_>, map: String) -> Result<Option<String>, String> {
    let s = core.settings.lock().unwrap().clone();
    Ok([host_dir(&s), s.player_dir.as_ref().map(PathBuf::from), headless_dir(&s)]
        .into_iter()
        .flatten()
        .find_map(|d| art::map_art(&d, &map)))
}

fn server_base(s: &Settings) -> String {
    format!("https://{}", game_addr(s, &s.launch_mode))
}

#[tauri::command]
async fn mod_pages(core: Ctx<'_>) -> Result<Vec<fika::ModPage>, String> {
    let s = core.settings.lock().unwrap().clone();
    let port = host_dir(&s).as_deref().map(install::server_port).unwrap_or(6969);
    if !remote_mode(&s.launch_mode) && !install::port_listening(port) {
        return Err("The server isn't running.".into());
    }
    fika::mod_pages(&core.http, &server_base(&s))
        .await
        .ok_or_else(|| "The server didn't answer.".into())
}

#[tauri::command]
fn open_mod_page(core: Ctx, path: String) -> Result<(), String> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains(char::is_whitespace) {
        return Err("Not a mod page path.".into());
    }
    let s = core.settings.lock().unwrap().clone();
    std::process::Command::new("explorer.exe")
        .arg(format!("{}{path}", server_base(&s)))
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn logs_since(core: Ctx, stream: usize, after: i64) -> logs::Chunk {
    core.logs.since(stream.min(2), after)
}

#[tauri::command]
fn clear_logs(core: Ctx, stream: usize) {
    core.logs.clear(stream.min(2));
}

#[tauri::command]
async fn save_text(app: tauri::AppHandle, name: String, text: String) -> Result<bool, String> {
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(&name)
        .add_filter("Text", &["txt", "log"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn open_folder(core: Ctx, which: String) -> Result<(), String> {
    let s = core.settings.lock().unwrap().clone();
    let host = host_dir(&s);
    let player = s.player_dir.as_ref().map(PathBuf::from);
    let target = match which.as_str() {
        "host" => host,
        "player" => player,
        "mods" => host.as_deref().and_then(install::spt_root).map(|r| r.join("user").join("mods")),
        "profiles" => host.as_deref().and_then(install::profiles_dir),
        "headless" => headless_dir(&s),
        "headless-log" => headless_dir(&s).map(|h| h.join("BepInEx")),
        "game-log" => player.map(|p| p.join("BepInEx")),
        other => {
            // config files are opened by root key + relative path
            let (root, rel) = other.split_once('|').ok_or("unknown folder")?;
            let roots = config_roots_of(&s);
            let r = roots.iter().find(|r| r.key == root).ok_or("unknown root")?;
            configs::resolve(Path::new(&r.path), rel)?.parent().map(Path::to_path_buf)
        }
    }
    .ok_or("That folder isn't set.")?;
    std::process::Command::new("explorer.exe")
        .arg(target)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn config_roots_of(s: &Settings) -> Vec<configs::Root> {
    configs::roots(
        host_dir(s).as_deref(),
        headless_dir(s).as_deref(),
        s.player_dir.as_ref().map(Path::new),
    )
}

fn config_root(core: &Core, key: &str) -> Result<PathBuf, String> {
    let s = core.settings.lock().unwrap().clone();
    config_roots_of(&s)
        .into_iter()
        .find(|r| r.key == key)
        .map(|r| PathBuf::from(r.path))
        .ok_or_else(|| "That config location isn't set.".to_string())
}

#[tauri::command]
fn config_roots(core: Ctx) -> Vec<configs::Root> {
    let s = core.settings.lock().unwrap().clone();
    config_roots_of(&s)
}

#[tauri::command]
async fn config_list(core: Ctx<'_>, root: String, all: bool) -> Result<Vec<configs::Entry>, String> {
    let r = config_root(&core, &root)?;
    tauri::async_runtime::spawn_blocking(move || configs::scan(&r, all))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn config_read(core: Ctx, root: String, rel: String) -> Result<configs::Doc, String> {
    let r = config_root(&core, &root)?;
    configs::read(&configs::resolve(&r, &rel)?)
}

#[tauri::command]
fn config_validate(rel: String, text: String) -> Result<String, String> {
    configs::validate(&rel, &text)
}

#[tauri::command(async)]
fn config_save(core: Ctx, root: String, rel: String, text: String, stamp: String) -> Result<String, String> {
    let r = config_root(&core, &root)?;
    configs::save(&configs::resolve(&r, &rel)?, &text, &stamp)
}

#[tauri::command]
async fn quit(core: Ctx<'_>, app: tauri::AppHandle) -> Result<(), String> {
    let c = core.inner().clone();
    let _ = tauri::async_runtime::spawn_blocking(move || procs::stop_all(&c, "quit")).await;
    ui_state::flush();
    app.exit(0);
    Ok(())
}

/// Set once the UI listens, so a page that never loaded can still be closed.
static CLOSE_GUARD: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn close_guard() {
    CLOSE_GUARD.store(true, SeqCst);
}

#[tauri::command]
fn ui_state_get() -> serde_json::Value {
    ui_state::get()
}

#[tauri::command]
fn ui_state_set(ui: serde_json::Value) {
    ui_state::set(ui);
}

/// Points history, raids and backups at the active install, adopting old shared backups.
fn bind_install(s: &Settings) {
    let h = host_dir(s);
    settings::set_host(h.clone());
    if let Some(h) = h {
        backups::adopt_legacy(&h);
        snapshots::adopt_legacy();
    }
}

fn main() {
    let Some(second_launch) = instance::claim(&settings::path()) else {
        return;
    };
    let logs = Arc::new(logs::Logs::default());
    let core = Arc::new(Core {
        settings: Mutex::new(Settings::load()),
        logs: logs.clone(),
        stack: procs::Stack::default(),
        http: fika::client(),
        web: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("http client"),
        sched: schedule::State::default(),
    });
    bind_install(&core.settings.lock().unwrap());
    history::trim();
    raids::trim();
    schedule::start(core.clone());
    raids::start(core.clone());

    // Tails run for the app's whole life so a stack started elsewhere still shows up
    let c = core.clone();
    logs::tail(logs.clone(), logs::HEADLESS, move || {
        headless_dir(&c.settings.lock().unwrap()).map(|h| install::bepinex_log(&h))
    });
    let c = core.clone();
    logs::tail(logs.clone(), logs::GAME, move || {
        c.settings
            .lock()
            .unwrap()
            .player_dir
            .as_ref()
            .map(|p| install::bepinex_log(Path::new(p)))
    });

    notify::register();

    let on_close = core.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(core)
        .on_window_event(move |window, event| match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => ui_state::track(window),
            tauri::WindowEvent::Focused(true) => ui_state::snap_back(window),
            tauri::WindowEvent::CloseRequested { api, .. } if CLOSE_GUARD.load(SeqCst) => {
                api.prevent_close();
                // the confirm would be invisible on a minimized window
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit("close-requested", ());
            }
            tauri::WindowEvent::Destroyed => {
                ui_state::flush();
                procs::stop_all(&on_close, "window closed");
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            boot,
            map_art,
            set_dir,
            pick_folder,
            save_settings,
            status,
            launch,
            stop,
            start_game,
            restart_headless,
            restart_server,
            connection_info,
            check_reach,
            notify_test,
            clear_cache,
            stop_headless,
            start_headless,
            history,
            history_clear,
            raids_list,
            escape_list,
            escapes_seen,
            raids_clear,
            export_diagnostics,
            health_check,
            backup_list,
            backup_create,
            backup_restore,
            backup_delete,
            backup_open,
            snapshot_list,
            snapshot_create,
            snapshot_compare,
            snapshot_read,
            snapshot_restore,
            snapshot_delete,
            config_backups,
            config_backup_read,
            next_restart,
            discord_test,
            list_profiles,
            profile_stats,
            lobby,
            mod_pages,
            open_mod_page,
            logs_since,
            clear_logs,
            save_text,
            open_folder,
            config_roots,
            config_list,
            config_read,
            config_validate,
            config_save,
            quit,
            close_guard,
            ui_state_get,
            ui_state_set
        ])
        .setup(move |app| {
            notify::init(app.handle().clone());
            if let Some(w) = app.get_webview_window("main") {
                // hidden in the config so the restored size doesn't visibly jump
                ui_state::restore(&w);
                ui_state::watch(w.clone());
                let _ = w.show();
                let _ = w.set_focus();
                second_launch.watch(w);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to start Fika Hub");
}
