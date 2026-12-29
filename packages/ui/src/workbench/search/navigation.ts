import { computed, nextTick, onScopeDispose, shallowRef, watch, type Ref } from "vue";
import type { EditorBookmark, EditorCore, EditorPresentation } from "@loreapp/editor-kernel";
import type { DocumentsService } from "@loreapp/kernel";
import type { DocumentStatus } from "@loreapp/mod-api";
import { mapPath, pathAffected } from "../tree";
import type { VaultState } from "../vault/state";
import { catalog, isFile, type SearchFile } from "./catalog";

export interface NavigationOptions {
  state: VaultState;
  editor: EditorCore;
  documents: DocumentsService;
  activeId: Readonly<Ref<string | null>>;
  tabs: Readonly<Ref<readonly DocumentStatus[]>>;
  blocked: Readonly<Ref<boolean>>;
  openEntry(path: string, title: string, accept?: (text: string) => boolean): Promise<boolean>;
}
export interface NavigationShell {
  readonly mobile: boolean;
  overlay?(): boolean;
  context(): string | null;
  mode(): EditorPresentation | null;
  show(entry: SearchFile, mode: EditorPresentation): void;
  leaveFile(): void;
}
export interface Place {
  readonly file: SearchFile | null;
  readonly mode: EditorPresentation | null;
  readonly point: EditorBookmark | null;
}
export interface Target {
  readonly file: SearchFile;
  readonly mode?: EditorPresentation;
  readonly point?: EditorBookmark | null;
  /** Recompute on confirmed content, including a recovery decision made during open. */
  readonly accept?: (text: string) => boolean;
  readonly locate?: (text: string) => boolean;
}

const limit = 50;
export function createNavigation(options: NavigationOptions) {
  const { state, activeId, editor, documents, blocked } = options;
  const shell = shallowRef<NavigationShell | null>(null);
  const entries = computed(() => catalog(state.tree.value));
  const paths = computed(() => new Map(entries.value.map((entry) => [entry.path, entry])));
  const context = computed(() =>
    paths.value.get(shell.value ? (shell.value.context() ?? "") : (activeId.value ?? "")),
  );
  const mode = computed(() =>
    shell.value ? shell.value.mode() : activeId.value ? "formatted" : null,
  );
  const files = computed(() => entries.value.filter(isFile));
  const recent = shallowRef<string[]>([]);
  const past = shallowRef<Place[]>([]),
    future = shallowRef<Place[]>([]);
  const origin = shallowRef<Place | null>(null);
  // Opening or cancelling search must not replace a previous return point.
  const pendingOrigin = shallowRef<Place | null>(null);
  const moving = shallowRef(false);
  let request = 0;
  let dismissWait: (() => void) | undefined;
  const titles = computed(() => {
    const result = new Map<string, string>();
    for (const tab of options.tabs.value) {
      const content = documents.getText(tab.id);
      const first = content.slice(0, 512).split("\n", 1)[0]!;
      result.set(tab.id, first.startsWith("# ") ? first.slice(2).trim() : tab.title);
    }
    return result;
  });
  watch(
    activeId,
    (id) => {
      if (id) recent.value = [id, ...recent.value.filter((p) => p !== id)].slice(0, limit);
    },
    { flush: "sync", immediate: true },
  );
  function invalidate() {
    request++;
    moving.value = false;
    dismissWait?.();
  }
  onScopeDispose(invalidate);
  watch(
    state.current,
    () => {
      invalidate();
      origin.value = pendingOrigin.value = null;
      recent.value = [];
      past.value = [];
      future.value = [];
    },
    { flush: "sync" },
  );
  watch(
    state.pathChange,
    (change) => {
      if (!change) return;
      invalidate();
      const update = (p: string) =>
        !pathAffected(p, change.from)
          ? p
          : change.to === null
            ? null
            : mapPath(p, change.from, change.to);
      const remap = (place: Place): Place[] => {
        const file = place.file;
        if (!file) return [place];
        const path = update(file.path);
        return path ? [{ ...place, file: { ...file, path } }] : [];
      };
      past.value = past.value.flatMap(remap);
      future.value = future.value.flatMap(remap);
      recent.value = recent.value.map(update).filter((path): path is string => path !== null);
      for (const point of [origin, pendingOrigin])
        if (point.value) point.value = remap(point.value)[0] ?? null;
    },
    { flush: "sync" },
  );
  function capture(): Place {
    const entry = context.value;
    if (!mode.value || !entry || !isFile(entry) || entry.path !== activeId.value)
      return { file: null, point: null, mode: null };
    return { file: entry, mode: mode.value, point: editor.captureLocation() };
  }
  function remember(place: Place) {
    if (place.file || shell.value?.mobile) past.value = [...past.value.slice(1 - limit), place];
    future.value = [];
  }
  async function waitForDecision() {
    if (!blocked.value) return;
    await new Promise<void>((resolve) => {
      const stop = watch(blocked, (b) => {
        if (!b) done();
      });
      function done() {
        stop();
        dismissWait = undefined;
        resolve();
      }
      dismissWait = done;
    });
    await nextTick();
  }
  const unavailable = () => {
    state.errorMessage.value = "原位置已变化，请重新查找。";
    return false;
  };
  async function move(target: Target | Place) {
    const attachment = state.current.value;
    if (
      !attachment ||
      blocked.value ||
      state.loading.value ||
      state.busy.value ||
      editor.isComposing()
    )
      return false;
    invalidate();
    const ticket = request;
    const file = target.file;
    if (!file) {
      shell.value?.leaveFile();
      return true;
    }
    const current = paths.value.get(file.path);
    if (!current || !isFile(current) || current.kind !== file.kind) return unavailable();
    if (current.entryKey !== file.entryKey && !documents.getKind(file.path)) return unavailable();
    const valid = () =>
      ticket === request &&
      state.current.value === attachment &&
      activeId.value === file.path &&
      !state.busy.value &&
      !state.loading.value;
    moving.value = true;
    try {
      const accept = (text: string) =>
        ticket === request &&
        attachment === state.current.value &&
        !editor.isComposing() &&
        (!("accept" in target) || !target.accept || target.accept(text));
      if (
        activeId.value !== file.path &&
        !(await options.openEntry(file.path, current.title, accept))
      )
        return false;
      if (!valid()) return false;
      state.revealAncestors(file.path);
      const destination = target.mode ?? (shell.value?.mobile ? "reading" : "formatted");
      // Active-id watchers switch routes and reset source mode before an explicit location wins.
      await nextTick();
      if (!valid()) return false;
      shell.value?.show(current, destination);
      await nextTick();
      await waitForDecision();
      if (!valid() || editor.isComposing() || editor.getSelection()?.documentId !== file.path)
        return false;
      editor.find.clear();
      if (target.point && !editor.restoreLocation(target.point)) return unavailable();
      if ("locate" in target && target.locate && !target.locate(documents.getText(file.path)))
        return unavailable();
      if (!shell.value?.mobile) editor.focus();
      return true;
    } finally {
      if (ticket === request) moving.value = false;
    }
  }
  async function visit(target: Target, source = capture()) {
    if (!(await move(target))) return false;
    remember(source);
    return true;
  }
  async function travel(direction: "back" | "forward") {
    const [from, to] = direction === "back" ? [past, future] : [future, past];
    const dest = from.value.at(-1);
    if (!dest || moving.value) return false;
    const source = capture();
    if (!(await move(dest))) return false;
    from.value = from.value.slice(0, -1);
    to.value = [...to.value.slice(1 - limit), source];
    return true;
  }
  async function returnToOrigin() {
    const dest = origin.value;
    if (!dest || moving.value) return false;
    const source = capture();
    if (!(await move(dest))) return false;
    if (source.file) remember(source);
    origin.value = null;
    return true;
  }
  return {
    entries,
    files,
    paths,
    context,
    mode,
    titles,
    recent,
    origin,
    pendingOrigin,
    coversEditor: computed(() => !!(shell.value?.mobile || shell.value?.overlay?.())),
    moving,
    capture,
    remember,
    visit,
    travel,
    returnToOrigin,
    canBack: computed(() => !!past.value.length),
    canForward: computed(() => !!future.value.length),
    attach(adapter: NavigationShell) {
      shell.value = adapter;
      return () => {
        if (shell.value === adapter) shell.value = null;
      };
    },
    mobile: computed(() => !!shell.value?.mobile),
  };
}
export type Navigation = ReturnType<typeof createNavigation>;
