import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ACTIVE_NATIVE_MENU_COMMAND_IDS, getCommandById, isActiveNativeMenuCommandId } from "./commands";

describe("ISS-UX-12 · actual native menu registry", () => {
  const rust = readFileSync("src-tauri/src/lib.rs", "utf8");
  const nativeMenu = readFileSync("src-tauri/src/native_menu.rs", "utf8");
  const builder = rust.split("let menu = MenuBuilder::new(app)")[1].split("app.set_menu(menu)")[0];
  // 前往菜单的动态项以 MenuItem 句柄插入，id 来自 native_menu.rs 的 DYNAMIC_NATIVE_MENU_IDS。
  const dynamicBlock = nativeMenu.split("pub const DYNAMIC_NATIVE_MENU_IDS")[1].split("];")[0];
  const dynamicIds = [...dynamicBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  expect(dynamicIds.length).toBeGreaterThan(0);
  expect(builder.match(/\.item\(&dynamic_menu_items\[\d\]\)/g)?.length).toBe(dynamicIds.length);
  const events = rust.split("match command_id {")[1].split("_ => {}")[0];
  const nativeIds = [
    "file-new-workspace", "file-open", "go-first-page", "go-last-page",
    "go-history-1", "go-history-2", "go-history-3", "go-history-4", "go-history-5", "help-about",
  ].sort();
  test("native menu builder and event emit arms match active frontend ids, excluding explicit OS commands", () => {
    const menuIds = [...builder.matchAll(/\.text\("([^"]+)"/g)].map(match => match[1]).concat(dynamicIds);
    const system = ["close-window", "view-fullscreen"];
    expect([...ACTIVE_NATIVE_MENU_COMMAND_IDS].sort()).toEqual(nativeIds);
    expect(menuIds.filter(id => !system.includes(id)).sort()).toEqual(nativeIds);
    expect(menuIds.filter(id => system.includes(id)).sort()).toEqual(system.sort());
    expect(rust).toContain('MenuItem::with_id(app, "file-new-window"');
    expect(builder).toContain(".item(&new_window)");
    const emitBlock = events.slice(events.indexOf('"file-new-workspace"'), events.indexOf('"help-about" =>'));
    const emitted = [...emitBlock.matchAll(/"(.*?)"/g)].map(match => match[1]).concat("help-about");
    expect(emitted.sort()).toEqual(nativeIds);
    expect(nativeIds.every(id => isActiveNativeMenuCommandId(id) && getCommandById(id))).toBe(true);
    expect(["settings-open", "view-settings", "view-summary", "view-zoom-in", "view-fit-page",
      "go-previous-page", "go-next-page", "go-back", "export-bates", "view-zoom-tool",
      "file-new-window", "close-window", "view-fullscreen", "unknown"].every(id => !isActiveNativeMenuCommandId(id))).toBe(true);
  });
});
