import { computed, ref, onScopeDispose, watch } from "vue";
import { textHash, type SearchBatch, type SearchSource } from "@loreapp/host";
import { projectText } from "@loreapp/editor-kernel";
import type { NavigationOptions, Navigation } from "./navigation";
import type { ExternalChange } from "@loreapp/kernel";
import { catalog, isFile, type SearchFile } from "./catalog";
import { pathAffected } from "../tree";
import { createProjector } from "./projector";
import { errorText } from "../format";

/** One indexing lane per attachment. Keep the large maps outside Vue. */
export function createIndex({ state, documents, tabs }: NavigationOptions, nav: Navigation) {
  const opened = computed(() => new Set(tabs.value.map((tab) => tab.id)));
  const disk = new Map<string, SearchSource>();
  const drafts = new Map<string, { source: string; version: string; display?: string }>();
  const failed = new Set<string>();
  const pending = new Map<string, number>();
  const worker = createProjector();
  let epoch = 0,
    serial = 0;
  let running: Promise<void> | undefined;
  let started = false,
    prunePending = false;
  const revision = ref(0),
    warning = ref(""),
    error = ref(""),
    building = ref(false);
  function reset() {
    epoch++;
    running = undefined;
    prunePending = false;
    building.value = false;
    worker.stop();
    pending.clear();
    disk.clear();
    failed.clear();
    drafts.clear();
    warning.value = "";
    error.value = "";
    revision.value++;
  }
  function queue(paths: readonly string[]) {
    for (const path of paths) {
      disk.delete(path);
      failed.delete(path);
      pending.set(path, ++serial);
    }
  }
  async function drain() {
    const vault = state.current.value,
      session = epoch;
    if (!vault) return;
    const api = vault.storage.search;
    if (!api) {
      error.value = "当前书库无法使用搜索服务。";
      return;
    }
    const current = () => session === epoch && state.current.value === vault;
    building.value = true;
    error.value = "";
    while (current() && (pending.size || prunePending)) {
      const retain = prunePending ? nav.files.value.map((f) => f.path) : undefined;
      prunePending = false;
      const tasks = new Map<string, number>();
      let markdownCount = 0;
      for (const [path, id] of pending) {
        tasks.set(path, id);
        if (nav.paths.value.get(path)?.kind === "document") markdownCount++;
        if (tasks.size >= (api.index ? 48 : 1) || markdownCount >= 4) break;
      }
      const paths = [...tasks.keys()];
      const fresh = (path: string) =>
        current() && tasks.has(path) && pending.get(path) === tasks.get(path);
      const ready = (entry: SearchSource) => {
        if (!fresh(entry.path)) return;
        pending.delete(entry.path);
        disk.set(entry.path, entry);
      };
      const complete = (result: SearchBatch) => {
        if (!current()) return;
        if (result.warning) warning.value = result.warning;
        for (const entry of result.ready) ready(entry);
      };
      try {
        if (api.index) {
          const batch = await api.index(paths, [], retain);
          if (!current()) return;
          complete(batch);
          const changed = batch.pending.filter((row) => fresh(row.path));
          if (changed.length) {
            const { projected } = await worker.project(changed);
            if (!current()) return;
            if (projected.length) complete(await api.index([], projected));
          }
        } else if (paths.length) {
          // SAF is a separate validation build. Respect its existing permission,
          // timeout and integrity checks, and keep the result only in this session.
          const path = paths[0]!;
          const { content, meta } = await vault.storage.open(path);
          if (fresh(path) && !meta.lossy)
            ready({
              path,
              version: textHash(content),
              overlay: projectText(content, meta.kind).text,
            });
        }
      } catch (reason) {
        if (!current()) return;
        error.value = errorText(reason);
      }
      if (!current()) return;
      for (const path of paths)
        if (fresh(path)) {
          pending.delete(path);
          failed.add(path);
        }
      revision.value++;
    }
  }
  function launch(prune = false) {
    if (prune) prunePending = true;
    if (running) return running;
    const session = epoch;
    running = drain()
      .catch((reason) => {
        if (epoch === session) error.value = errorText(reason);
      })
      .finally(() => {
        if (epoch !== session) return;
        running = undefined;
        building.value = false;
        if ((pending.size || prunePending) && state.current.value?.storage.search) void launch();
      });
    return running;
  }
  function rebuild() {
    reset();
    started = true;
    queue(nav.files.value.map((f) => f.path));
    return launch(true);
  }
  function start() {
    if (!started) void rebuild();
  }
  async function settle() {
    const vault = state.current.value;
    start();
    for (let active = running; active && vault === state.current.value; active = running)
      await active;
    return !!vault && vault === state.current.value;
  }
  function invalidate(path: string) {
    if (!started || !nav.paths.value.has(path)) return;
    queue([path]);
    revision.value++;
    void launch();
  }
  function refresh(changes?: readonly ExternalChange[]) {
    if (!started) return;
    // On resume the OS may have dropped events. A specific filesystem batch
    // only invalidates the affected files (even if the directory scan failed).
    if (!changes) {
      void rebuild();
      return;
    }
    if (!changes.length) return;
    const paths = new Set<string>();
    for (const { relPath } of changes) {
      const entry = nav.paths.value.get(relPath);
      if (entry && isFile(entry)) paths.add(relPath);
      else
        for (const file of nav.files.value)
          if (pathAffected(file.path, relPath)) paths.add(file.path);
    }
    if (!paths.size) return;
    queue([...paths]);
    revision.value++;
    void launch();
  }
  // The document service publishes confirmed text, never an IME preedit.
  function get(file: SearchFile): SearchSource | undefined {
    const path = file.path;
    const cached = disk.get(path);
    if (!opened.value.has(path)) return cached;
    const source = documents.getText(path);
    let copy = drafts.get(path);
    if (!copy || copy.source !== source) {
      copy = { source, version: textHash(source) };
      drafts.set(path, copy);
    }
    if (copy.version === cached?.version) return cached;
    copy.display ??= projectText(source, file.kind).text;
    return { path, version: copy.version, overlay: copy.display };
  }
  const off = [
    documents.events.on("save", (path, outcome) => {
      if (outcome === "saved") invalidate(path);
    }),
    documents.events.on("reload", (path) => {
      drafts.delete(path);
      invalidate(path);
    }),
    documents.events.on("change", (path) => {
      if (started && drafts.get(path)?.source !== documents.getText(path)) {
        drafts.delete(path);
        revision.value++;
      }
    }),
    documents.events.on("close", (path) => {
      if (drafts.delete(path)) revision.value++;
    }),
  ];
  watch(
    state.current,
    () => {
      started = false;
      reset();
    },
    { flush: "sync" },
  );
  watch(
    state.tree,
    (_, previous) => {
      if (!started) return;
      const old = new Map(
        catalog(previous)
          .filter(isFile)
          .map((file) => [file.path, file]),
      );
      const changed: string[] = [];
      for (const file of nav.files.value) {
        const before = old.get(file.path);
        if (!before || before.kind !== file.kind || before.entryKey !== file.entryKey)
          changed.push(file.path);
        old.delete(file.path);
      }
      for (const path of old.keys()) {
        pending.delete(path);
        failed.delete(path);
        disk.delete(path);
        drafts.delete(path);
      }
      if (!changed.length && !old.size) return;
      queue(changed);
      revision.value++;
      void launch(old.size > 0);
    },
    { flush: "sync" },
  );
  watch(
    state.pathChange,
    (change) => {
      if (change) refresh([{ relPath: change.from, kind: "deleted" }]);
    },
    { flush: "sync" },
  );
  onScopeDispose(() => {
    for (const fn of off) fn();
    reset();
  });
  return {
    start,
    settle,
    get,
    available: (path: string) => opened.value.has(path) || disk.has(path),
    refresh,
    rebuild,
    revision,
    warning,
    error,
    building,
    invalidate,
    failed,
  };
}
export type SearchIndex = ReturnType<typeof createIndex>;
