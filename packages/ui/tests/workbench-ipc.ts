import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, expect, onTestFinished, vi } from "vitest";

import { createHostBridge } from "@loreapp/host";

import { createRuntime } from "../src/workbench/__tests__/fixtures/workbench";
import { createWorkbenchStore } from "../src/workbench/workbench-store";

let executable: string;
const snapshots = mkdtempSync(join(tmpdir(), "lore-cargo-binaries-"));
process.once("exit", () => rmSync(snapshots, { recursive: true, force: true }));

/** Cargo replaces executables when another worker refreshes the same target;
 * run each test from a private snapshot so concurrent builds cannot remove
 * the binary while it is being spawned. */
function snapshotExecutable(path: string, target: string): string {
  const copy = join(snapshots, `${target}-${process.pid}`);
  for (let attempt = 0; ; attempt++) {
    try {
      copyFileSync(path, copy);
      chmodSync(copy, 0o755);
      return copy;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== "ENOENT" && code !== "ETXTBSY") || attempt >= 200) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

// Ask Cargo for the artifact path so custom target directories work as well.
export function cargoExecutable(target: "workbench_ipc" | "lore_vault"): string {
  const example = target === "workbench_ipc";
  const output = execFileSync(
    "cargo",
    [
      example ? "build" : "test",
      "--locked",
      "-p",
      "lore-vault",
      ...(example ? ["--example", target] : ["--lib", "--no-run"]),
      "--message-format=json-render-diagnostics",
    ],
    {
      cwd: resolve(import.meta.dirname, "../../.."),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  for (const line of output.trim().split("\n")) {
    const artifact = JSON.parse(line);
    if (artifact.target?.name === target && artifact.executable) {
      return snapshotExecutable(artifact.executable, target);
    }
  }
  throw new Error("Cargo did not produce " + target);
}

beforeAll(() => {
  executable = cargoExecutable("workbench_ipc");
}, 300_000);

export const original = "旧稿.md";
export const chapter = "样书/正文/原章.md";
export const sourceText = "第1章 来信\r\n第二段。";
export const fixedTime = 1_700_000_000;

/** On Unix the file key alone can distinguish this version. Elsewhere
 * change the bytes too, while keeping the timestamp identical. */
export function replaceAtFixedTime(root: string, rel: string) {
  const file = join(root, rel);
  const next = join(root, "替代文件.md");
  const external = process.platform === "win32" ? "另一份原文。" : readFileSync(file, "utf8");
  writeFileSync(next, external);
  utimesSync(next, fixedTime, fixedTime);
  renameSync(next, file);
  return external;
}

/** Compare names, empty directories, and raw bytes, including hidden data. */
export function snapshot(root: string) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, encoding: "utf8" }).map((name) => {
      const path = join(root, name);
      return [name, statSync(path).isFile() ? readFileSync(path) : null];
    }),
  );
}

export function dropReply(run: () => unknown): never {
  run();
  throw new Error("IPC reply lost");
}

export const warning = "临时文件清理失败，请核对。";
export function injectCleanupWarning(run: () => unknown) {
  const reply = run() as { result: { status: string; value: object } };
  return { ...reply, result: { ...reply.result, value: { ...reply.result.value, warning } } };
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((finish) => {
    release = finish;
  });
  return { promise, release };
}

/** Only the picker, editor view and IPC transport are simulated. Each command
 * runs in a fresh process so the disk is the only durable source of state. */
export async function start() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lore-vault-test-journal-workbench-")));
  const root = join(dir, "vault");
  const other = join(dir, "other");
  const data = join(dir, "data");
  const source = join(dir, "来稿.txt");
  const trace: string[] = [];
  const errors: unknown[] = [];
  const hooks = new Map<string, (run: () => unknown) => unknown>();
  const shutdown: Array<() => Promise<void>> = [];
  onTestFinished(async () => {
    try {
      for (const close of shutdown) await close();
      expect(errors, "subprocess failures must never look like expected IPC faults").toEqual([]);
      expect([...hooks.keys()], "unused fault injections").toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      localStorage.clear();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  mkdirSync(data);
  mkdirSync(other);
  mkdirSync(join(root, "样书/.lore"), { recursive: true });
  mkdirSync(join(root, "样书/正文"));
  writeFileSync(join(root, "样书/.lore/book.json"), JSON.stringify({ version: 1, title: "样书" }));
  writeFileSync(join(root, original), "第一份正文。");
  writeFileSync(join(root, chapter), "# 原章\n正文。\n");
  writeFileSync(join(other, original), "另一书库。");
  writeFileSync(source, sourceText);

  function invoke(cmd: string, args: unknown) {
    trace.push(cmd);
    const hook = hooks.get(cmd);
    hooks.delete(cmd);
    function run(): unknown {
      let reply;
      try {
        reply = JSON.parse(
          execFileSync(executable, [], {
            cwd: dir,
            input: JSON.stringify({ cmd, args }),
            encoding: "utf8",
          }),
        );
      } catch (error) {
        errors.push(error);
        throw error;
      }
      if (reply.error) throw reply.error;
      return reply.value;
    }
    return hook ? hook(run) : run();
  }
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });

  function pause(cmd: string, phase: "dispatch" | "reply") {
    const ready = gate();
    const resume = gate();
    const hold = (run: () => unknown) => {
      if (phase === "dispatch") {
        ready.release();
        return resume.promise.then(run);
      }
      const reply = run();
      ready.release();
      return resume.promise.then(() => reply);
    };
    hooks.set(cmd, hold);
    return { ready: ready.promise, resume: resume.release };
  }

  async function attach(path = root) {
    const bridge = createHostBridge();
    const { kernel, runtime, startComposition, endComposition } = createRuntime();
    const store = createWorkbenchStore({ runtime, bridge, shellKind: "mobile" });
    let closed = false;
    async function close() {
      if (closed) return;
      closed = true;
      await store.dispose();
      await kernel.dispose();
    }
    shutdown.push(close);
    bridge.pickVaultFolder = async () => path;
    await store.chooseVault();
    expect(store.vaultPath.value).toBe(path);
    return { store, bridge, docs: kernel.documents, close, startComposition, endComposition };
  }
  const session = await attach();
  expect(session.store.errorMessage.value).toBeNull();
  trace.length = 0;
  return {
    ...session,
    attach,
    root,
    other,
    data,
    source,
    trace,
    hooks,
    holdReply: (cmd: string) => pause(cmd, "reply"),
    holdDispatch: (cmd: string) => pause(cmd, "dispatch"),
    read: (rel: string) => readFileSync(join(root, rel), "utf8"),
    writes: () =>
      trace.filter((cmd) =>
        ["mutate_vault", "save_file", "reconcile_rename", "abandon_rename"].includes(cmd),
      ),
  };
}

export const draft = "未到自动保存时间的草稿。\n第二段。";

/** Simulate a stopped app after its recovery debounce, before autosave. */
export async function writeDraft(rel: string, text = draft) {
  const fixture = await start();
  const { store, docs, root, data, trace, close, read, writes } = fixture;
  if (rel === "来稿.md") writeFileSync(join(root, rel), "旧正文。");
  const body = read(rel);
  utimesSync(join(root, rel), fixedTime, fixedTime);
  vi.useFakeTimers();
  expect(await store.openEntry(rel, rel)).toBe(true);
  docs.updateContent(rel, text);
  await vi.advanceTimersByTimeAsync(500);
  expect(trace.filter((command) => command === "write_recovery")).toHaveLength(1);
  expect(store.activeTab.value?.recoveryError).toBeNull();
  expect(writes()).toEqual([]);
  expect(read(rel)).toBe(body);
  const folder = rel === chapter ? root : data;
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) =>
    /[a-f0-9]{32}\.json$/.test(name),
  );
  expect(files).toHaveLength(1);
  const file = join(folder, files[0]!);
  const bytes = readFileSync(file);
  await close();
  trace.length = 0;
  return { ...fixture, body, file, bytes };
}
