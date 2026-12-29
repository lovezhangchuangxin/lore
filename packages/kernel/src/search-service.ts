import { Service, type Context } from "cordis";
import {
  LocalizedTextSchema,
  localizeText,
  type NavigationApi,
  type SearchApi,
  type SearchProvider,
  type SearchMatch,
  type SearchOptions,
  type SearchSuggestion,
} from "@loreapp/mod-api";

interface Entry {
  provider: SearchProvider;
  owner: string | null;
  calls: Set<AbortController>;
}
export type SearchBackend = Pick<SearchApi, "query"> & NavigationApi;

/** Command-like services are available before the UI is mounted. Providers
 * are tied to their registering fiber, including outstanding async calls. */
export class SearchService extends Service implements SearchApi {
  private readonly sources = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private backend: SearchBackend | null = null;
  private readonly owner: (ctx: Context) => string | null;
  private readonly report: (owner: string | null, error: unknown) => void;
  constructor(
    ctx: Context,
    owner: (ctx: Context) => string | null,
    report: (owner: string | null, error: unknown) => void,
  ) {
    super(ctx, "search");
    this.owner = owner;
    this.report = report;
  }
  attach(backend: SearchBackend) {
    this.backend = backend;
    return () => {
      if (this.backend === backend) this.backend = null;
    };
  }
  async query(text: string, options?: SearchOptions) {
    if (typeof text !== "string" || !text.length) throw new TypeError("检索词不能为空。");
    if (!this.backend) throw new Error("尚未连接工作台。");
    return this.backend.query(text, options);
  }
  registerSource(provider: SearchProvider) {
    if (
      !provider ||
      typeof provider.id !== "string" ||
      !provider.id.trim() ||
      typeof provider.run !== "function" ||
      !LocalizedTextSchema.safeParse(provider.title).success
    )
      throw new TypeError("搜索来源格式无效。");
    const id = provider.id;
    const entry: Entry = { provider, owner: this.owner(this.ctx), calls: new Set() };
    return this.ctx.effect(
      () => {
        if (this.sources.has(id)) throw new Error("搜索来源已注册 " + id);
        this.sources.set(id, entry);
        this.notify();
        return () => {
          if (this.sources.get(id) !== entry) return;
          this.sources.delete(id);
          for (const call of entry.calls) call.abort();
          this.notify();
        };
      },
      "search.registerSource(" + id + ")",
    );
  }
  list() {
    return Array.from(this.sources, ([id, { provider }]) => ({
      id,
      title: localizeText(provider.title, "zh-CN"),
    }));
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private notify() {
    for (const fn of this.listeners) fn();
  }
  async suggest(
    id: string,
    query: string,
    signal: AbortSignal,
  ): Promise<readonly SearchSuggestion[]> {
    const entry = this.sources.get(id);
    if (!entry || signal.aborted) return [];
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    entry.calls.add(controller);
    try {
      const cancelled = new Promise<[]>((resolve) =>
        controller.signal.addEventListener("abort", () => resolve([]), { once: true }),
      );
      const rows = await Promise.race([entry.provider.run(query, controller.signal), cancelled]);
      if (controller.signal.aborted) return [];
      if (!Array.isArray(rows)) throw new TypeError("搜索来源应返回列表。");
      return rows.slice(0, 40).map((item: SearchSuggestion) => {
        if (
          !item ||
          typeof item.label !== "string" ||
          !item.match ||
          typeof item.match.matched !== "string"
        )
          throw new TypeError("无法识别扩展搜索结果。");
        return { label: item.label, match: item.match };
      });
    } catch (error) {
      if (controller.signal.aborted) return [];
      this.report(entry.owner, error);
      throw new Error("扩展搜索失败，请重试或切回正文搜索。", { cause: error });
    } finally {
      signal.removeEventListener("abort", abort);
      entry.calls.delete(controller);
    }
  }
}

export class NavigationService extends Service implements NavigationApi {
  private backend: NavigationApi | null = null;
  constructor(ctx: Context) {
    super(ctx, "navigation");
  }
  attach(backend: NavigationApi) {
    this.backend = backend;
    return () => {
      if (this.backend === backend) this.backend = null;
    };
  }
  async reveal(match: SearchMatch) {
    return this.backend?.reveal(match) ?? false;
  }
  async open(path: string) {
    return this.backend?.open(path) ?? false;
  }
  async back() {
    return this.backend?.back() ?? false;
  }
  async forward() {
    return this.backend?.forward() ?? false;
  }
  async returnToOrigin() {
    return this.backend?.returnToOrigin() ?? false;
  }
}
