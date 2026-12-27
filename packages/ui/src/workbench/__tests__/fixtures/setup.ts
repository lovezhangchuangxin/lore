import { effectScope } from "vue";
import { onTestFinished } from "vitest";

import type { VaultTree } from "@loreapp/host";

import { createSessionStore } from "../../vault/sessions";
import { createWorkbenchStore, type WorkbenchStoreOptions } from "../../workbench-store";
import { CHAPTER_A, CHAPTER_B, TREE, createBridge, createRuntime } from "./workbench";

type SetupOptions = Pick<WorkbenchStoreOptions, "beforeInitialize" | "shellKind"> & {
  host?: ReturnType<typeof createBridge>;
};

/** Each test owns the shell, store and kernel, including on early failure. */
export function setup({ host: provided, ...options }: SetupOptions = {}) {
  const host = provided ?? createBridge();
  if (!provided) host.setPicker("/a");
  const runtime = createRuntime();
  const shell = effectScope();
  const store = shell.run(() =>
    createWorkbenchStore({
      bridge: host.bridge,
      runtime: runtime.runtime,
      shellKind: "desktop",
      ...options,
    }),
  )!;
  onTestFinished(async () => {
    shell.stop();
    await store.dispose();
    await runtime.kernel.dispose();
  });
  return { host, store, shell, runtime, documents: runtime.kernel.documents };
}

export function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export function remember(path: string) {
  localStorage.setItem(
    "lore.sessions",
    JSON.stringify({
      [path]: { tabs: [CHAPTER_A, CHAPTER_B], activeId: CHAPTER_A },
    }),
  );
}

export function stored() {
  return createSessionStore().get("/a");
}

export function withDocuments(...titles: string[]): VaultTree {
  const documents = titles.map((title, index) => ({
    entryKey: (index + 1).toString(16).padStart(64, "0"),
    title,
    fileName: `${title}.md`,
    relPath: `${title}.md`,
  }));
  return { ...TREE, documents };
}
