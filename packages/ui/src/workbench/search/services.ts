import { onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import type { Kernel, SearchBackend } from "@loreapp/kernel";
import type { SearchMatch, SearchSuggestion } from "@loreapp/mod-api";
import { textHash, type SearchSource } from "@loreapp/host";
import { displayPosition, projectText, sourceRange } from "@loreapp/editor-kernel";
import { isFile, type SearchFile } from "./catalog";
import type { Navigation, NavigationOptions, Target } from "./navigation";
import type { createResults } from "./results";
import { errorText } from "../format";

interface Controls {
  query: Ref<string>;
  provider: Ref<string>;
  earlier: Ref<boolean>;
  returning: Ref<"results" | "quick" | null>;
  original(): Promise<boolean>;
}

/** Mod results are not serialized. A location is bound to its exact tree,
 * vault and text, and a copy or stale result cannot address another vault. */
export function bindSearchServices(
  kernel: Kernel,
  options: NavigationOptions,
  nav: Navigation,
  content: ReturnType<typeof createResults>,
  controls: Controls,
) {
  const { editor, state, documents } = options;
  const { index } = content;
  const targets = new WeakMap<SearchMatch, Target>();
  const { provider, returning, query, earlier } = controls;
  let disposed = false;
  async function navigate(target: Target) {
    if (disposed || nav.moving.value) return false;
    const source = nav.capture();
    const ok = await nav.visit(target, source);
    if (ok) {
      if (content.live.value) content.arrive();
      else {
        nav.origin.value = source;
        if (nav.mobile.value) returning.value = "quick";
      }
    }
    return ok;
  }
  const backend: SearchBackend = {
    async query(
      term,
      { scope = "vault", kind, path, matchCase = false, signal, skipFiles = 0, skipHits = 0 } = {},
    ) {
      const vault = state.current.value;
      const api = vault?.storage.search;
      if (!vault || !api || disposed) throw new Error("尚未打开可搜索的书库。");
      const tree = state.tree.value;
      const current = () => !disposed && vault === state.current.value && tree === state.tree.value;
      const context = nav.context.value;
      const book = scope === "vault" ? undefined : context?.book;
      if (scope !== "vault" && !book) throw new Error("请先打开一本书。");
      if (![skipFiles, skipHits].every((n) => Number.isSafeInteger(n) && n >= 0))
        throw new RangeError("分页位置无效。");
      signal?.throwIfAborted();
      let stop: { file: SearchFile; until: number; version: string } | undefined;
      if (scope === "earlier") {
        const { point, file } = nav.capture();
        if (!point || file?.kind !== "chapter") throw new Error("请先在章节中选择前文起点。");
        const source = documents.getText(file.path);
        stop = {
          file,
          until: displayPosition(projectText(source, file.kind), point.boundary),
          version: textHash(source),
        };
      }
      if (!(await index.settle()) || !current()) throw new Error("书库已变化，请重新搜索。");
      signal?.throwIfAborted();
      const files: SearchSource[] = [];
      let incomplete = false;
      for (const file of nav.files.value) {
        if (
          (path !== undefined && path !== file.path) ||
          (kind && file.kind !== kind) ||
          (book && file.book !== book)
        )
          continue;
        if (stop && (!file.position || file.position > stop.file.position!)) continue;
        const item = index.get(file);
        if (!item) {
          incomplete = true;
          continue;
        }
        if (stop?.file.path === file.path) {
          if (item.version !== stop.version) throw new Error("前文起点已变化。");
          files.push({ ...item, until: stop.until });
        } else files.push(item);
      }
      const reverse = !!stop;
      const revision = index.revision.value;
      const page = await api.query({
        files: reverse ? files.toReversed() : files,
        query: term,
        matchCase,
        reverse,
        skipFiles,
        skipHits,
        fileLimit: path ? 1 : 24,
        hitLimit: path ? 40 : 4,
        expanded: false,
      });
      signal?.throwIfAborted();
      if (!current() || revision !== index.revision.value)
        throw new Error("书稿已变化，请重新搜索。");
      const groups = page.groups.map((group) => {
        const file = nav.paths.value.get(group.path);
        if (!file || !isFile(file) || index.get(file)?.version !== group.version)
          throw new Error("检索结果已过期。");
        const valid = (text: string) =>
          current() &&
          textHash(text) === group.version &&
          (!stop || index.get(stop.file)?.version === stop.version);
        const hits = group.hits.map(({ offset, paragraph, before, matched, after }) => {
          const result: SearchMatch = Object.freeze({
            path: file.path,
            kind: file.kind,
            paragraph,
            before,
            matched,
            after,
          });
          targets.set(result, {
            file,
            accept: valid,
            locate: (text) => {
              if (!valid(text)) return false;
              const p = projectText(text, file.kind);
              if (p.text.slice(offset, offset + matched.length) !== matched) return false;
              const { from, to } = sourceRange(p, offset, offset + matched.length);
              return editor.revealRange(from, to);
            },
          });
          return result;
        });
        return Object.freeze({ path: file.path, count: group.count, hits: Object.freeze(hits) });
      });
      return Object.freeze({
        groups: Object.freeze(groups),
        total: page.total,
        fileCount: page.fileCount,
        incomplete: incomplete || !!page.missing.length,
      });
    },
    async reveal(match) {
      const target = targets.get(match);
      return target ? navigate(target) : false;
    },
    async open(path) {
      const file = nav.paths.value.get(path);
      return file && isFile(file) ? navigate({ file }) : false;
    },
    back: () => nav.travel("back"),
    forward: () => nav.travel("forward"),
    returnToOrigin: controls.original,
  };
  const detach = kernel.search.attach(backend),
    detachNav = kernel.navigation.attach(backend);
  const sources = shallowRef(kernel.search.list());
  const rows = shallowRef<readonly SearchSuggestion[]>([]);
  const error = ref(""),
    pending = ref(false);
  const unsubscribe = kernel.search.subscribe(() => {
    sources.value = kernel.search.list();
    if (!sources.value.some((s) => s.id === provider.value)) provider.value = "";
  });
  watch(
    [earlier, state.current, content.live],
    () => {
      if (earlier.value || !content.live.value) provider.value = "";
    },
    { flush: "sync" },
  );
  watch(
    [provider, query, content.live, index.revision, state.tree],
    ([id, text, live], _, onCleanup) => {
      pending.value = false;
      error.value = "";
      rows.value = [];
      if (!id || !text || !live || earlier.value) return;
      pending.value = true;
      const cancel = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const items = await kernel.search.suggest(id, text, cancel.signal);
          if (!cancel.signal.aborted) rows.value = items.filter((item) => targets.has(item.match));
        } catch (reason) {
          if (!cancel.signal.aborted) error.value = errorText(reason);
        } finally {
          if (!cancel.signal.aborted) pending.value = false;
        }
      }, 100);
      onCleanup(() => {
        clearTimeout(timer);
        cancel.abort();
      });
    },
  );
  onScopeDispose(() => {
    disposed = true;
    unsubscribe();
    detach();
    detachNav();
  });
  return {
    sources,
    rows,
    error,
    pending,
    provider,
    async choose(row: SearchSuggestion) {
      const target = targets.get(row.match);
      const id = provider.value;
      const term = query.value;
      const current = () =>
        !disposed &&
        content.live.value &&
        id === provider.value &&
        term === query.value &&
        rows.value.includes(row);
      if (!target || !current()) return;
      const ok = await navigate({
        ...target,
        accept: (text) => current() && !!target.accept?.(text),
        locate: (text) => current() && !!target.locate?.(text),
      });
      if (!ok && current()) error.value = "位置已变化，请重新查找。";
    },
  };
}
