use std::path::Path;
use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE};

pub struct Instance(usize);

/// One Hub per settings file, so copies kept inside different installs can still run side by side.
/// Returns None after waking the Hub that already owns it.
pub fn claim(settings: &Path) -> Option<Instance> {
    let key = settings.to_string_lossy().to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325u64, |x, b| {
        (x ^ b as u64).wrapping_mul(0x0100_0000_01b3)
    });
    let name: Vec<u16> = format!("Local\\FikaHub-{key:016x}\0").encode_utf16().collect();
    unsafe {
        let event = CreateEventW(std::ptr::null(), 0, 0, name.as_ptr());
        if !event.is_null() && GetLastError() == ERROR_ALREADY_EXISTS {
            SetEvent(event);
            return None;
        }
        Some(Instance(event as usize))
    }
}

impl Instance {
    pub fn watch(&self, window: tauri::WebviewWindow) {
        let event = self.0;
        if event == 0 {
            return;
        }
        std::thread::spawn(move || {
            while unsafe { WaitForSingleObject(event as HANDLE, INFINITE) } == WAIT_OBJECT_0 {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        });
    }
}
