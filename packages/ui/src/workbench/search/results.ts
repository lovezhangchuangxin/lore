import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import { displayPosition, projectText } from "@loreapp/editor-kernel";
import {
  textHash,
  type SearchHit,
  type SearchGroup,
  type SearchPage,
  type SearchRequest,
  type SearchSource,
} from "@loreapp/host";
import type { Navigation, NavigationOptions } from "./navigation";
import { isFile, type SearchFile } from "./catalog";
import { createIndex } from "./indexing";
import { errorText } from "../format";

const key = (group: SearchGroup, hit: SearchHit) => group.path + ":" + hit.offset;
interface Filters {
  query: Ref<string>;
  provider: Ref<string>;
  matchCase: Ref<boolean>;
  earlier: Ref<boolean>;
  results: Ref<boolean>;
  returning: Ref<"quick" | "results" | null>;
  find: Ref<boolean>;
}
interface Boundary {
  path: string;
  book: string;
  version: string;
  until: number;
  paragraph: number;
}
const empty = (): SearchPage => ({ groups: [], total: 0, fileCount: 0, missing: [] });
const pageSize = 24;

export function createResults(options: NavigationOptions, nav: Navigation, filters: Filters) {
  const { results, earlier, query, matchCase, returning, find } = filters;
  const { state, editor, documents } = options;
  const index = createIndex(options, nav);
  const scope = ref("");
  const kind = ref<"all" | "chapter" | "document">("all");
  const reverse = ref(false);
  const boundary = shallowRef<Boundary | null>(null);
  const page = shallowRef<SearchPage>(empty());
  const searching = ref(false),
    more = ref(false),
    error = ref("");
  const scroll = ref(0),
    selected = ref("");
  const expanded = shallowRef(new Map<string, SearchGroup>());
  let requested = pageSize;
  const loadingGroup = ref("");
  const versions = computed(() => {
    const badges = new Map<string, string>();
    for (const tab of options.tabs.value) {
      if (tab.conflict) badges.set(tab.id, "本地稿 · 有冲突");
      else if (tab.unconfirmed) badges.set(tab.id, "本地稿 · 写入待核对");
      else if (tab.saveState !== "saved") badges.set(tab.id, "本地稿");
    }
    return badges;
  });
  const containers = computed(() => nav.entries.value.filter((item) => !isFile(item)));
  const live = computed(() => results.value || returning.value === "results");
  const range = computed(() => {
    if (earlier.value) {
      const start = boundary.value;
      const file = start && nav.paths.value.get(start.path);
      if (!start || !file?.position || file.book !== start.book) return [];
      const stop = file.position;
      return nav.files.value.filter(
        (f) => f.book === start.book && f.position && f.position <= stop,
      );
    }
    return nav.files.value.filter(
      (file) =>
        (!scope.value || file.path.startsWith(scope.value + "/")) &&
        (kind.value === "all" || kind.value === file.kind),
    );
  });
  const progress = computed(() => {
    void index.revision.value;
    let ready = 0,
      failed = 0;
    for (const file of range.value) {
      if (index.available(file.path)) ready++;
      else if (index.failed.has(file.path)) failed++;
    }
    return { ready, failed, total: range.value.length };
  });
  let ticket = 0,
    interaction = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    interaction++;
    ticket++;
    clearTimeout(timer);
    timer = undefined;
    if (selected.value && !find.value) editor.find.clear();
    page.value = empty();
    scroll.value = 0;
    selected.value = "";
    expanded.value = new Map();
    requested = pageSize;
    error.value = "";
    searching.value = more.value = false;
    loadingGroup.value = "";
  }
  function begin(previous: boolean, container?: string) {
    clear();
    const place = nav.capture();
    const file = place.file;
    if (previous && (!place.point || file?.kind !== "chapter" || !file.book)) return;
    returning.value = null;
    nav.pendingOrigin.value = place;
    boundary.value = null;
    if (previous && place.point && file?.book) {
      const text = documents.getText(file.path);
      boundary.value = {
        path: file.path,
        book: file.book,
        version: textHash(text),
        until: displayPosition(projectText(text, file.kind), place.point.boundary),
        paragraph: text.slice(0, place.point.boundary).split("\n").length,
      };
    }
    earlier.value = previous;
    reverse.value = previous;
    const here = nav.context.value;
    scope.value = container ?? (here?.kind === "folder" ? here.path : (here?.book ?? ""));
    kind.value = "all";
    results.value = true;
    index.start();
    schedule(true);
  }
  function arrive() {
    if (nav.pendingOrigin.value) {
      const start = nav.pendingOrigin.value;
      nav.origin.value = start.file || nav.mobile.value ? start : null;
      nav.pendingOrigin.value = null;
    }
    if (nav.coversEditor.value) {
      returning.value = "results";
      results.value = false;
    }
  }
  function leaveEarlier() {
    earlier.value = false;
    reverse.value = false;
    kind.value = "all";
  }
  function sources(files: readonly SearchFile[]) {
    const start = earlier.value ? boundary.value : null;
    if (
      earlier.value &&
      (!start || !range.value.length || index.get(range.value.at(-1)!)?.version !== start.version)
    ) {
      throw new Error("前文起点已变化，请回到原稿重新查前文。");
    }
    const items: SearchSource[] = [];
    for (const file of files) {
      const entry = index.get(file);
      if (!entry) continue;
      items.push(entry.path === start?.path ? { ...entry, until: start.until } : entry);
    }
    return reverse.value ? items.toReversed() : items;
  }
  async function request(files: readonly SearchFile[], overrides: Partial<SearchRequest> = {}) {
    const api = state.current.value?.storage.search;
    if (!api) throw new Error("搜索服务不可用。");
    if (scope.value && !earlier.value && !nav.paths.value.has(scope.value))
      throw new Error("原搜索范围已变化，请重新选择。");
    const inputs = sources(files);
    const payload: SearchRequest = {
      files: inputs,
      query: query.value,
      matchCase: matchCase.value,
      reverse: reverse.value,
      skipFiles: 0,
      fileLimit: pageSize,
      skipHits: 0,
      hitLimit: 2,
      expanded: false,
      ...overrides,
    };
    return api.query(payload);
  }
  async function run(append = false) {
    const seq = ++ticket;
    if (append) more.value = true;
    else searching.value = true;
    error.value = "";
    try {
      const files = range.value;
      const previous = page.value.groups;
      const result = await request(files, { skipFiles: append ? previous.length : 0 });
      if (seq !== ticket || !live.value) return;
      if (append) {
        result.groups = [...previous, ...result.groups];
        requested = Math.max(requested, result.groups.length);
      } else {
        // Refresh every page the reader requested. Keep IPC payloads bounded and
        // abandon the whole snapshot if the query or index changes between pages.
        while (result.groups.length < Math.min(requested, result.fileCount)) {
          const next = await request(files, { skipFiles: result.groups.length });
          if (seq !== ticket || !live.value) return;
          if (!next.groups.length || next.fileCount !== result.fileCount || next.missing.length)
            throw new Error("搜索结果已变化，请重试。");
          result.groups.push(...next.groups);
        }
      }
      if (result.missing.length) error.value = "部分缓存已变化，请重试。";
      const old = new Map(previous.map((group) => [group.path, group]));
      const details = new Map(expanded.value);
      result.groups = result.groups.map((group) => {
        const saved = details.get(group.path) ?? old.get(group.path);
        if (saved && saved.version === group.version && saved.count === group.count) return saved;
        details.delete(group.path);
        return group;
      });
      if (!index.building.value) {
        const paths = new Set(result.groups.map((group) => group.path));
        for (const path of details.keys()) if (!paths.has(path)) details.delete(path);
      }
      expanded.value = details;
      page.value = result;
    } catch (reason) {
      if (seq === ticket) {
        error.value = errorText(reason);
        if (!append) page.value = empty();
      }
    } finally {
      if (seq === ticket) searching.value = more.value = false;
    }
  }
  function schedule(immediate = false) {
    if (!live.value || !query.value || filters.provider.value) return;
    ticket++;
    more.value = false;
    loadingGroup.value = "";
    searching.value = true;
    if (timer && !immediate) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = undefined;
        void run();
      },
      immediate ? 0 : 85,
    );
  }
  watch(
    [query, matchCase, kind, scope, reverse, earlier, filters.provider],
    () => {
      clear();
      schedule();
    },
    { flush: "sync" },
  );
  watch(index.revision, () => {
    if (live.value) schedule();
  });
  watch(index.building, (busy) => {
    if (!busy && live.value) schedule(true);
  });
  watch(
    state.tree,
    () => {
      if (!live.value) return;
      interaction++;
      if (scope.value && !nav.paths.value.has(scope.value)) {
        page.value = empty();
        error.value = "原搜索范围已变化，请重新选择。";
      }
      schedule(true);
    },
    { flush: "sync" },
  );
  watch(
    state.current,
    () => {
      clear();
      scope.value = "";
      kind.value = "all";
      reverse.value = false;
      boundary.value = null;
    },
    { flush: "sync" },
  );
  watch(
    live,
    (show) => {
      if (!show) {
        nav.pendingOrigin.value = null;
        clear();
      }
    },
    { flush: "sync" },
  );
  onScopeDispose(() => {
    ticket++;
    interaction++;
    clearTimeout(timer);
  });
  function retry() {
    clear();
    void index.rebuild();
    schedule(true);
  }
  async function detail(group: SearchGroup, append: boolean) {
    const file = nav.paths.value.get(group.path);
    if (!file || !isFile(file) || loadingGroup.value || more.value) return;
    const seq = ticket;
    loadingGroup.value = group.path;
    try {
      const result = await request([file], {
        fileLimit: 1,
        hitLimit: 10,
        skipHits: append ? group.hits.length : 0,
        expanded: true,
      });
      if (seq !== ticket) return;
      const row = result.groups[0];
      if (!row || row.version !== group.version) {
        schedule(true);
        return;
      }
      if (append) row.hits = [...group.hits, ...row.hits];
      expanded.value = new Map(expanded.value).set(group.path, row);
      page.value = {
        ...page.value,
        groups: page.value.groups.map((g) => (g.path === row.path ? row : g)),
      };
    } catch (reason) {
      if (seq === ticket) error.value = errorText(reason);
    } finally {
      if (seq === ticket) loadingGroup.value = "";
    }
  }
  function collapse(group: SearchGroup) {
    const next = new Map(expanded.value);
    next.delete(group.path);
    expanded.value = next;
  }
  async function visit(group: SearchGroup, hit: SearchHit) {
    const file = nav.paths.value.get(group.path);
    if (!file || !isFile(file) || nav.moving.value || !live.value) return;
    if (index.get(file)?.version !== group.version || !page.value.groups.includes(group)) {
      error.value = "位置或内容已变化，请重新搜索。";
      schedule(true);
      return;
    }
    const seq = interaction;
    const start = earlier.value ? boundary.value : null;
    const term = query.value,
      exact = matchCase.value;
    const until = start?.path === file.path ? start.until : undefined;
    const valid = (text: string) => {
      if (seq !== interaction || textHash(text) !== group.version) return false;
      const projected = projectText(text, file.kind).text;
      return (
        (until === undefined || hit.offset + term.length <= until) &&
        projected.slice(hit.offset, hit.offset + term.length) === hit.matched
      );
    };
    selected.value = key(group, hit);
    const ok = await nav.visit({
      file,
      accept: valid,
      locate: (text) => {
        if (!valid(text)) return false;
        return !!editor.find.start(term, exact, true, hit.offset, until)?.count;
      },
    });
    if (seq !== interaction) return;
    if (!ok) {
      error.value = "位置或内容已变化，请重新搜索。";
      index.invalidate(file.path);
      return;
    }
    arrive();
  }
  return {
    scope,
    kind,
    reverse,
    boundary,
    containers,
    versions,
    begin,
    arrive,
    leaveEarlier,
    progress,
    page,
    more,
    searching,
    scroll,
    selected,
    error,
    expanded,
    loadingGroup,
    index,
    live,
    visit,
    key,
    detail,
    collapse,
    retry,
    loadMore: () => {
      if (
        !searching.value &&
        !loadingGroup.value &&
        !more.value &&
        page.value.fileCount > page.value.groups.length
      )
        void run(true);
    },
  };
}
