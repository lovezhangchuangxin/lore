import type { MockArgs, InstallTauriMockOptions } from "./types";
import { FIRST_VAULT } from "./books";
import { createSearchCommands } from "./search";
import { createDisk } from "./disk";
import { installEvents } from "./events";
import { createFileCommands, digest, encoder } from "./files";
import { createFontCommands } from "./fonts";
import { createMutationCommands } from "./mutations";
import { createRecovery } from "./recovery";

// Recreate the WebView and callback registry on every navigation. Only the
// simulated disk and recovery logs survive a reload (via localStorage).
export function install(options: InstallTauriMockOptions) {
  const disk = createDisk(options);
  const { state, treeCopy, vaultIdFor } = disk;
  const recovery = createRecovery(disk);
  const events = installEvents(disk, recovery);
  const pick = () =>
    state.dialogPaths.length
      ? (state.dialogPaths.shift() ?? null)
      : (state.nextVaultPath ?? FIRST_VAULT);
  const commands: Record<string, (args: MockArgs) => unknown> = {
    ...events.commands,
    ...recovery.commands,
    ...createFileCommands(disk, recovery),
    ...createSearchCommands(disk),
    ...createMutationCommands(disk, recovery),
    ...createFontCommands(disk),
    pick_mobile_vault: pick,
    "plugin:dialog|open": pick,
    "plugin:window|show": () => undefined,
    "plugin:window|set_focus": () => undefined,
    "plugin:window|destroy"() {
      state.windowDestroyed += 1;
      return undefined;
    },
    "plugin:app|exit"() {
      state.appExited += 1;
      return undefined;
    },
    read_document_image(args: MockArgs) {
      const path = String(args.relPath);
      const encoded = !state.deleted.includes(path) && options.images?.[path];
      if (!encoded) throw { code: "not-found", message: "image not found" };
      return Uint8Array.from(atob(encoded), (item) => item.charCodeAt(0)).buffer;
    },
    scan_vault() {
      return treeCopy();
    },
    register_vault(args: MockArgs) {
      const vaultPath = String(args.vaultPath);
      return {
        vaultId: vaultIdFor(vaultPath),
        deviceId: state.deviceId,
        deviceName: state.deviceName,
      };
    },
    start_watching(args: MockArgs) {
      state.watchedVaultPath = String(args.vaultPath);
      return undefined;
    },
    stop_watching() {
      state.watchedVaultPath = null;
      return undefined;
    },
    async list_mods() {
      const response = await fetch("/mods/index.json");
      if (!response.ok) {
        throw { code: "io", message: "mods index not found" };
      }
      return { entries: await response.json(), warnings: options.modWarnings ?? [] };
    },
    async read_mod_file(args: MockArgs) {
      if (typeof args.official !== "boolean") throw new Error("missing Mod source");
      const modId = String(args.modId);
      const version = String(args.version);
      const relativePath = String(args.relativePath);
      const response = await fetch(`/mods/${modId}/${version}/${relativePath}`);
      const contentType = response.headers.get("content-type") ?? "";
      if (!response.ok || !contentType.includes("javascript")) {
        throw { code: "io", message: `mod file not found: ${relativePath}` };
      }
      return await response.text();
    },
  };
  const internals = {
    metadata: { currentWindow: { label: "main" } },
    ...events.callbacks,
    convertFileSrc: (path: string) => path,
    invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
      state.calls.push(cmd);
      const forced = state.failNext[cmd];
      if (forced) {
        delete state.failNext[cmd];
        if (
          cmd === "save_file" ||
          cmd === "mutate_vault" ||
          cmd === "reconcile_rename" ||
          cmd === "abandon_rename"
        )
          return { status: "rejected", ...forced };
        throw forced;
      }
      if (!Object.hasOwn(commands, cmd)) throw new Error(`unhandled mock command: ${cmd}`);
      return commands[cmd]!(args);
    },
  };
  const { invoke } = internals;
  const transport = {
    ...internals,
    invoke: async (cmd: string, { request, ...args }: Record<string, unknown> = {}) => {
      if (!request) return invoke(cmd, args);
      const { id, contentHash } = request as { id: string; contentHash: string | null };
      const change = args.change as { content?: unknown } | undefined;
      const submitted =
        typeof args.content === "string"
          ? args.content
          : typeof change?.content === "string"
            ? change.content
            : null;
      if (submitted !== null && contentHash !== (await digest(encoder.encode(submitted))))
        throw new Error("body mismatch");
      return { requestId: id, relPath: args.relPath ?? null, result: await invoke(cmd, args) };
    },
  };
  window.__TAURI_INTERNALS__ = transport;
}
