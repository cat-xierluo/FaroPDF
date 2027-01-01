//! Native menu availability that follows the live document state.
//!
//! The menu itself is built once at startup, so the dynamic items keep their
//! `MenuItem` handles here and the frontend republishes document/history state
//! through `set_native_menu_availability`. The enablement rule is pure so it can
//! be unit-tested without a Tauri runtime.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::menu::MenuItem;
use tauri::Manager;

/// Menu items whose enabled state depends on the document or browsing history.
pub const DYNAMIC_NATIVE_MENU_IDS: &[&str] = &[
    "go-first-page",
    "go-last-page",
    "go-history-1",
    "go-history-2",
    "go-history-3",
    "go-history-4",
    "go-history-5",
];

/// Menu items that stay enabled regardless of document state (OS or app-level roles).
pub const STATIC_NATIVE_MENU_IDS: &[&str] = &["file-new-window", "file-new-workspace", "file-open", "close-window", "view-fullscreen", "help-about"];

#[derive(Default)]
pub struct NativeMenuState {
    items: Mutex<HashMap<String, MenuItem<tauri::Wry>>>,
}

impl NativeMenuState {
    pub fn insert(&self, id: &str, item: MenuItem<tauri::Wry>) {
        if let Ok(mut items) = self.items.lock() {
            items.insert(id.to_string(), item);
        }
    }

    fn items(&self) -> Vec<(String, MenuItem<tauri::Wry>)> {
        self.items.lock().map(|items| items.iter().map(|(id, item)| (id.clone(), item.clone())).collect()).unwrap_or_default()
    }
}

/// Pure enablement rule shared by the command and its tests.
///
/// First/last page need an open document. History slot N needs a document and at
/// least N recorded visits; the frontend reports the recorded history depth.
pub fn native_menu_item_enabled(id: &str, has_document: bool, history_depth: usize) -> bool {
    match id {
        "go-first-page" | "go-last-page" => has_document,
        "go-history-1" | "go-history-2" | "go-history-3" | "go-history-4" | "go-history-5" => {
            has_document && id[11..].parse::<usize>().map(|slot| history_depth >= slot).unwrap_or(false)
        }
        _ => true,
    }
}

/// Apply document/history state to every dynamic native menu item.
pub fn apply_native_menu_availability(state: &NativeMenuState, has_document: bool, history_depth: usize) {
    for (id, item) in state.items() {
        let _ = item.set_enabled(native_menu_item_enabled(&id, has_document, history_depth));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_and_last_page_follow_document_presence() {
        assert!(native_menu_item_enabled("go-first-page", true, 0));
        assert!(native_menu_item_enabled("go-last-page", true, 0));
        assert!(!native_menu_item_enabled("go-first-page", false, 0));
        assert!(!native_menu_item_enabled("go-last-page", false, 3));
    }

    #[test]
    fn history_slots_require_matching_depth_and_a_document() {
        assert!(native_menu_item_enabled("go-history-1", true, 1));
        assert!(native_menu_item_enabled("go-history-3", true, 5));
        assert!(!native_menu_item_enabled("go-history-4", true, 3));
        assert!(!native_menu_item_enabled("go-history-1", false, 5));
    }

    #[test]
    fn static_and_unknown_ids_stay_enabled() {
        for id in STATIC_NATIVE_MENU_IDS {
            assert!(native_menu_item_enabled(id, false, 0), "{id}");
        }
        assert!(native_menu_item_enabled("not-a-menu-item", false, 0));
    }

    #[test]
    fn dynamic_and_static_lists_cover_each_other() {
        for id in DYNAMIC_NATIVE_MENU_IDS {
            assert!(!STATIC_NATIVE_MENU_IDS.contains(id), "{id} listed as both dynamic and static");
        }
    }
}
