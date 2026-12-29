import { computed, effectScope, ref, watch } from "vue";
import { projectText, displayPosition, type Heading } from "@loreapp/editor-kernel";
import type { Kernel } from "@loreapp/kernel";
import { bindSearchServices } from "./services";
import { createNavigation, type NavigationOptions } from "./navigation";
import { createResults } from "./results";
import type { SearchFile } from "./catalog";

export type JumpMode = "file" | "position" | "heading";
export type Tool = "jump" | "find" | "search" | "earlier";
export const searchPanelId = "lore.search";

export function createSearchController(options: NavigationOptions, kernel: Kernel) {
  const commands = kernel.ctx.commands;
  const scope = effectScope(true);
  const controller = scope.run(() => {
    const { editor, documents, state, activeId, blocked } = options;
    const nav = createNavigation(options);
    const jump = ref<JumpMode | null>(null);
    const find = ref(false);
    const results = ref(false);
    const focusRequest = ref(0);
    const query = ref("");
    const matchCase = ref(false);
    const earlier = ref(false);
    const returning = ref<"quick" | "results" | null>(null);
    const provider = ref("");
    const content = createResults(options, nav, {
      query,
      matchCase,
      earlier,
      results,
      returning,
      find,
      provider,
    });
    const extensions = bindSearchServices(kernel, options, nav, content, {
      query,
      provider,
      earlier,
      returning,
      original,
    });
    const canUse = computed(
      () => !!state.current.value && !state.busy.value && !state.loading.value && !blocked.value,
    );
    function selected() {
      const sel = editor.getSelection();
      const kind = sel && documents.getKind(sel.documentId);
      if (!nav.mode.value || !sel || !kind || sel.to <= sel.from || sel.to - sel.from > 300)
        return "";
      const p = projectText(documents.getText(sel.documentId), kind, nav.mode.value === "source");
      return (
        p.text
          .slice(displayPosition(p, sel.from), displayPosition(p, sel.to))
          .trim()
          .split("\n")[0] ?? ""
      );
    }
    function open(tool: Tool, input?: string, mode: JumpMode = "file", container?: string) {
      if (!canUse.value || editor.isComposing() || nav.moving.value) return;
      if (tool === "find" && !nav.mode.value) return;
      if (tool === "earlier" && (!nav.mode.value || nav.context.value?.kind !== "chapter")) return;
      if (
        tool === "search" &&
        !results.value &&
        returning.value === "results" &&
        input === undefined &&
        container === undefined
      ) {
        find.value = false;
        jump.value = null;
        results.value = true;
        return;
      }
      if (tool === "jump") {
        jump.value = mode;
      } else {
        const value = input ?? (selected() || query.value);
        query.value = value;
        jump.value = null;
        find.value = tool === "find";
        if (find.value) {
          results.value = false;
          if (!nav.mobile.value) returning.value = null;
        } else if (!results.value || tool === "earlier" || container !== undefined)
          content.begin(tool === "earlier", container);
        else if (earlier.value) content.leaveEarlier();
      }
      focusRequest.value++;
    }
    async function choose(file: SearchFile, heading?: Heading) {
      const start = nav.capture();
      jump.value = null;
      const ok = await nav.visit(
        {
          file,
          mode: heading ? (start.mode ?? undefined) : undefined,
          locate: heading
            ? (source) => {
                const current = projectText(source, file.kind).headings.find(
                  (h) => h.from === heading.from && h.title === heading.title,
                );
                return !!current && editor.revealRange(current.from);
              }
            : undefined,
        },
        start,
      );
      if (ok) {
        if (content.live.value) content.arrive();
        else {
          nav.origin.value = start.file || nav.mobile.value ? start : null;
          if (nav.mobile.value) returning.value = "quick";
        }
      }
    }
    async function original() {
      if (!nav.origin.value) return false;
      results.value = false;
      jump.value = null;
      find.value = false;
      const ok = await nav.returnToOrigin();
      if (ok) returning.value = null;
      return ok;
    }
    function closeResults() {
      results.value = false;
      if (returning.value !== "results") return;
      if (nav.mobile.value && nav.origin.value) void original();
      else returning.value = null;
    }
    function handleBack() {
      if (jump.value) {
        jump.value = null;
        return true;
      }
      if (find.value) {
        find.value = false;
        return true;
      }
      if (results.value) {
        closeResults();
        return true;
      }
      if (returning.value === "results") {
        results.value = true;
        return true;
      }
      if (returning.value === "quick") {
        returning.value = null;
        void nav.travel("back").then((ok) => {
          if (ok) nav.origin.value = null;
        });
        return true;
      }
      return false;
    }
    watch(
      find,
      (show) => {
        if (!show) editor.find.clear();
      },
      { flush: "sync" },
    );
    watch(
      nav.moving,
      (moving) => {
        if (moving) find.value = false;
      },
      { flush: "sync" },
    );
    watch(
      activeId,
      () => {
        find.value = false;
        if (!nav.moving.value) {
          returning.value = null;
          if (content.selected.value) editor.find.clear();
        }
      },
      { flush: "sync" },
    );
    watch(
      state.current,
      () => {
        jump.value = null;
        find.value = false;
        results.value = false;
        query.value = "";
        matchCase.value = false;
        earlier.value = false;
        returning.value = null;
      },
      { flush: "sync" },
    );
    return {
      nav,
      content,
      extensions,
      open,
      query,
      matchCase,
      jump,
      find,
      results,
      earlier,
      returning,
      focusRequest,
      canUse,
      choose,
      original,
      closeResults,
      handleBack,
    };
  })!;
  const disposeCommands = [
    ...(
      [
        ["jump", "快速跳转"],
        ["find", "当前文件查找"],
        ["search", "搜索内容"],
        ["earlier", "查前文"],
      ] as const
    ).map(([tool, label]) =>
      commands.register({
        id: "lore." + tool,
        title: { "zh-CN": label },
        run: () => controller.open(tool),
      }),
    ),
    ...(["back", "forward"] as const).map((direction) =>
      commands.register({ id: "lore." + direction, run: () => controller.nav.travel(direction) }),
    ),
    commands.register({ id: "lore.returnToOrigin", run: controller.original }),
  ];
  return {
    ...controller,
    dispose() {
      scope.stop();
      for (const fn of disposeCommands) fn();
    },
  };
}
export type SearchController = ReturnType<typeof createSearchController>;
