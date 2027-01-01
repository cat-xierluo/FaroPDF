import { listen } from "@tauri-apps/api/event";
import { isActiveNativeMenuCommandId, type AppCommandId } from "./commands";
import { listenOptions } from "./windowTarget";

export const NATIVE_MENU_COMMAND_EVENT = "faropdf://command";

interface NativeMenuCommandPayload {
  id?: unknown;
}

export type NativeMenuCommandHandler = (commandId: AppCommandId) => void;

export async function subscribeNativeMenuCommands(handler: NativeMenuCommandHandler): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => undefined;
  }

  return listen<NativeMenuCommandPayload>(NATIVE_MENU_COMMAND_EVENT, (event) => {
    const commandId = parseNativeMenuCommand(event.payload);
    if (commandId) {
      handler(commandId);
    }
  }, listenOptions());
}

function parseNativeMenuCommand(payload: NativeMenuCommandPayload): AppCommandId | null {
  // 无法从历史 catalog 推断当前发布面。已迁移入口、冻结能力和 OS 命令
  // 均不应由此事件触发；异常 payload 同样拒绝。
  return isActiveNativeMenuCommandId(payload?.id) ? payload.id : null;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
