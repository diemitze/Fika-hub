use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::Mutex;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq)]
pub struct Geom {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    max: bool,
    /// middle of the screen the window belongs on, which a maximized window's normal spot doesn't tell
    #[serde(default)]
    home: Option<(i32, i32)>,
}

#[derive(Serialize, Deserialize, Default)]
struct File {
    window: Option<Geom>,
    #[serde(default)]
    ui: Value,
}

static FILE: Mutex<Option<File>> = Mutex::new(None);

fn path() -> std::path::PathBuf {
    crate::settings::data_dir().join("ui.json")
}

fn with<R>(f: impl FnOnce(&mut File) -> R) -> R {
    let mut g = FILE.lock().unwrap();
    let file = g.get_or_insert_with(|| {
        std::fs::read_to_string(path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    });
    f(file)
}

fn save() {
    // several threads save, and they share one temp file
    static SAVING: Mutex<()> = Mutex::new(());
    let _one = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let text = with(|f| serde_json::to_string_pretty(f).unwrap_or_default());
    let _ = std::fs::create_dir_all(crate::settings::data_dir());
    let _ = crate::settings::write_atomic(&path(), text.as_bytes());
}

pub fn get() -> Value {
    with(|f| f.ui.clone())
}

pub fn set(ui: Value) {
    with(|f| f.ui = ui);
    save();
}

// Tarkov shoves the window onto its own screen while it runs
static GAME_UP: AtomicBool = AtomicBool::new(false);

pub fn set_game_up(up: bool) {
    if GAME_UP.swap(up, Relaxed) != up {
        // the window can get shoved as the game starts or exits, so keep guarding a bit longer
        guard(15);
        recheck();
    }
}

static GUARD_UNTIL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Treat the window as being shoved around for the next few seconds, e.g. while the game launches.
pub fn guard(secs: u64) {
    GUARD_UNTIL.store(now_ms() + secs * 1000, Relaxed);
}

fn guarding() -> bool {
    GAME_UP.load(Relaxed) || now_ms() < GUARD_UNTIL.load(Relaxed)
}

static WIN: Mutex<Option<WebviewWindow>> = Mutex::new(None);

pub fn watch(w: WebviewWindow) {
    *WIN.lock().unwrap() = Some(w);
}

/// A few one-off checks right after the game starts or exits, when Windows does the shoving.
pub fn recheck() {
    std::thread::spawn(|| {
        for wait in [1, 2, 3, 4, 5] {
            std::thread::sleep(std::time::Duration::from_secs(wait));
            let w = WIN.lock().unwrap().clone();
            if let Some(w) = w {
                if !w.is_focused().unwrap_or(false) {
                    snap_now(&w.as_ref().window());
                }
            }
        }
    });
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Screen {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

impl Screen {
    fn of(m: &tauri::Monitor) -> Self {
        let (p, s) = (m.position(), m.size());
        Self {
            x: p.x,
            y: p.y,
            w: s.width as i32,
            h: s.height as i32,
        }
    }
    fn has(&self, (x, y): (i32, i32)) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
    fn middle(&self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
}

impl Geom {
    fn middle(&self) -> (i32, i32) {
        (self.x + self.w as i32 / 2, self.y + self.h as i32 / 2)
    }

    fn home_of(&self, screens: &[Screen]) -> Option<Screen> {
        let at = self.home.unwrap_or_else(|| self.middle());
        screens.iter().copied().find(|s| s.has(at))
    }

    /// Where the normal window goes on its home screen. The saved spot when it's there, centred otherwise.
    fn spot(&self, s: &Screen) -> (i32, i32, u32, u32) {
        let fits = (self.w as i32) < s.w && (self.h as i32) < s.h;
        if s.has(self.middle()) && fits {
            return (self.x, self.y, self.w, self.h);
        }
        let (w, h) = if fits && self.w >= 600 && self.h >= 400 {
            (self.w as i32, self.h as i32)
        } else {
            (1320.min(s.w - 80), 840.min(s.h - 80))
        };
        (s.x + (s.w - w) / 2, s.y + (s.h - h) / 2, w as u32, h as u32)
    }
}

fn screens(w: &tauri::Window) -> Vec<Screen> {
    w.available_monitors().unwrap_or_default().iter().map(Screen::of).collect()
}

fn mouse_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { GetAsyncKeyState(VK_LBUTTON as i32) < 0 }
}

static MINIMIZED: AtomicBool = AtomicBool::new(false);
static RETURNING: AtomicBool = AtomicBool::new(false);

/// Called on move and resize. Learns the window's place, but only from moves the user made.
pub fn track(w: &tauri::Window) {
    if w.is_minimized().unwrap_or(false) {
        MINIMIZED.store(true, Relaxed);
        return;
    }
    came_back(w);
    // Tarkov, sleeping screens and Windows itself move the window too, mostly while it's in the background
    if RETURNING.load(Relaxed) || !w.is_focused().unwrap_or(false) {
        return;
    }
    let Ok(Some(now)) = w.current_monitor() else { return };
    let now = Screen::of(&now);
    let known = with(|f| f.window);
    // home is asleep or unplugged, so only a drag means the user wants it elsewhere
    if known.is_some_and(|g| g.home_of(&screens(w)).is_none()) && !mouse_down() {
        return;
    }
    let (Ok(p), Ok(s)) = (w.outer_position(), w.inner_size()) else {
        return;
    };
    // the size changes a moment before the maximized flag does
    let max = w.is_maximized().unwrap_or(false) || (s.width as i32 >= now.w && s.height as i32 >= now.h - 1);
    with(|f| {
        let mut g = f.window.unwrap_or_default();
        g.max = max;
        g.home = Some(now.middle());
        if !max {
            (g.x, g.y, g.w, g.h) = (p.x, p.y, s.width, s.height);
        }
        f.window = Some(g);
    });
}

/// After a restore from minimized, Windows sometimes picks the main screen. Checks a few times and undoes it.
fn came_back(w: &tauri::Window) {
    if !MINIMIZED.swap(false, Relaxed) {
        return;
    }
    RETURNING.store(true, Relaxed);
    let w = w.clone();
    std::thread::spawn(move || {
        for wait in [60, 200, 500] {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            snap_now(&w);
        }
        RETURNING.store(false, Relaxed);
    });
}

pub fn flush() {
    if with(|f| f.window.is_some()) {
        save();
    }
}

pub fn restore(w: &WebviewWindow) {
    let Some(g) = with(|f| f.window) else { return };
    // without its screen, e.g. an unplugged second one, it opens centred on the main one
    if let Some(home) = g.home_of(&screens(&w.as_ref().window())) {
        let (x, y, width, height) = g.spot(&home);
        // twice, moving to a screen with other scaling resizes the window
        for _ in 0..2 {
            let _ = w.set_position(PhysicalPosition::new(x, y));
            let _ = w.set_size(PhysicalSize::new(width, height));
        }
    }
    if g.max {
        let _ = w.maximize();
    }
}

/// On focus while the game runs, puts the window back on the screen it was saved on.
pub fn snap_back(w: &tauri::Window) {
    came_back(w);
    if !guarding() {
        return;
    }
    let w = w.clone();
    // let the restore from minimized settle before reading where it landed
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(250));
        snap_now(&w);
    });
}

fn snap_now(w: &tauri::Window) {
    let Some(g) = with(|f| f.window) else { return };
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let Some(home) = g.home_of(&screens(w)) else { return };
    let Ok(Some(now)) = w.current_monitor() else { return };
    if Screen::of(&now) == home {
        return;
    }
    let was_max = w.is_maximized().unwrap_or(false);
    if was_max {
        let _ = w.unmaximize();
    }
    let (x, y, width, height) = g.spot(&home);
    let _ = w.set_position(PhysicalPosition::new(x, y));
    let _ = w.set_size(PhysicalSize::new(width, height));
    if g.max || was_max {
        let _ = w.maximize();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Screen = Screen {
        x: 0,
        y: 0,
        w: 2560,
        h: 1440,
    };
    const SIDE: Screen = Screen {
        x: -1920,
        y: 359,
        w: 1920,
        h: 1080,
    };

    #[test]
    fn a_maximized_window_keeps_its_own_screen() {
        // the normal spot is on the main screen, but it was maximized on the side one
        let g = Geom {
            x: 600,
            y: 300,
            w: 1320,
            h: 840,
            max: true,
            home: Some(SIDE.middle()),
        };
        assert_eq!(g.home_of(&[MAIN, SIDE]), Some(SIDE));
        assert_eq!(g.spot(&SIDE), (-1620, 479, 1320, 840));
        assert_eq!(g.home_of(&[MAIN]), None);
    }

    #[test]
    fn a_normal_window_keeps_its_exact_spot() {
        let g = Geom {
            x: -1800,
            y: 400,
            w: 1400,
            h: 900,
            max: false,
            home: Some(SIDE.middle()),
        };
        assert_eq!(g.spot(&SIDE), (-1800, 400, 1400, 900));
    }

    #[test]
    fn a_full_screen_sized_spot_is_replaced() {
        let old: Geom = serde_json::from_str(r#"{"x":-8,"y":-8,"w":2560,"h":1439,"max":true}"#).unwrap();
        assert_eq!(old.home_of(&[MAIN, SIDE]), Some(MAIN));
        assert_eq!(old.spot(&MAIN), (620, 300, 1320, 840));
    }
}
