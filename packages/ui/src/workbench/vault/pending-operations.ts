import type { DraftRecords, RenameAbandonCatalog, RenameAbandonReceipt } from "@loreapp/host";
import type { DocumentsService } from "@loreapp/kernel";

import { errorText } from "../format";
import { pathsOverlap } from "../tree";
import type { AttachedVault, VaultState } from "./state";
import { finishReview, readReview, restoreReview } from "./write-review";

function records(vault: AttachedVault | null): DraftRecords {
  if (!vault || vault.storage.recovery.kind !== "records")
    throw new Error("此书库无本机草稿目录。");
  return vault.storage.recovery;
}

/** All plan reads share one generation, including reads triggered by a mutation. */
export function createPendingOperations(
  state: VaultState,
  documents: Pick<DocumentsService, "withClosedPaths">,
  refresh: (vault: AttachedVault, warnings: string[]) => Promise<boolean>,
) {
  const { current, busy, loading, errorMessage, pathChange, operationUncertain, pendingRename } =
    state;

  // Closing and reopening the dialog can leave multiple reads in flight on
  // the same attachment. A resolution invalidates every earlier observation.
  let planRequest = 0;
  async function reviewPlan(
    vault: AttachedVault,
    warnings: string[],
  ): Promise<"checked" | "stale" | "failed"> {
    const request = ++planRequest;
    const isCurrent = () => current.value === vault && request === planRequest;
    const { recovery } = vault.storage;
    if (recovery.kind !== "records") return "checked";
    try {
      const plan = await recovery.pendingRename();
      if (!isCurrent()) return "stale";
      pendingRename.value = plan;
      return "checked";
    } catch (error) {
      if (!isCurrent()) return "stale";
      warnings.push("读取改名计划失败，请在书库恢复中核对。" + errorText(error));
      return "failed";
    }
  }

  async function uncertain(vault: AttachedVault, what: string, reason: string): Promise<void> {
    if (current.value !== vault) return;
    operationUncertain.value = true;
    state.needsReview.value = what + "结果需要核对，请检查实际文件和恢复记录。";
    const warnings = [state.needsReview.value, reason];
    if (await refresh(vault, warnings)) warnings.push("已重新扫描书库，未重复提交。");
    if (current.value !== vault) return;
    await reviewPlan(vault, warnings);
    if (current.value === vault) errorMessage.value = warnings.join(" ");
  }

  async function review() {
    const vault = current.value;
    if (!vault || busy.value || loading.value) return false;
    busy.value = true;
    const warnings: string[] = [];
    // Confirmation is about the notice the user saw, even if another
    // window replaced it while the dialog was open.
    const expected = state.reviewToken.value;
    try {
      if (expected !== readReview(vault)) {
        state.reviewToken.value = null;
        restoreReview(state, vault);
        errorMessage.value = "待核对的操作已变化，请核对最新提示。";
        return false;
      }
      const ok = await refresh(vault, warnings);
      if (current.value !== vault) return false;
      const result = await reviewPlan(vault, warnings);
      if (current.value !== vault || result === "stale") return false;
      if (!ok || result === "failed" || pendingRename.value || state.tree.value?.safPending) {
        errorMessage.value = warnings.join(" ") || "请在恢复中心先核对未完成的操作。";
        return false;
      }
      finishReview(vault, expected);
      state.reviewToken.value = null;
      operationUncertain.value = false;
      state.needsReview.value = null;
      restoreReview(state, vault);
      errorMessage.value = state.needsReview.value;
      return !operationUncertain.value;
    } finally {
      busy.value = false;
    }
  }

  async function reconcileRename(token: string) {
    const vault = current.value;
    const plan = pendingRename.value;
    if (
      !vault ||
      !plan ||
      !plan.from ||
      !plan.to ||
      !token ||
      token !== plan.token ||
      busy.value ||
      loading.value
    )
      return false;
    ++planRequest;
    const paths = [plan.from, plan.to];
    busy.value = true;
    const warnings: string[] = [];
    try {
      const result = await documents.withClosedPaths(
        (id) => paths.some((path) => pathsOverlap(id, path)),
        (occupied) => records(vault).reconcile(token, occupied),
        "核对",
      );
      if (current.value !== vault) return false;
      if (
        result.status === "unconfirmed" ||
        (result.status === "committed" && !paths.includes(result.value.relPath))
      ) {
        await uncertain(
          vault,
          "改名核对",
          result.status === "unconfirmed" ? result.message : "回执与改名位置不符。",
        );
        return false;
      }
      if (result.status === "rejected") warnings.push(result.message);
      else {
        pendingRename.value = null;
        if (result.value.warning) warnings.push(result.value.warning);
        if (result.value.relPath === plan.to) pathChange.value = { from: plan.from, to: plan.to };
      }
      await reviewPlan(vault, warnings);
      if (current.value !== vault) return false;
      await refresh(vault, warnings);
      if (current.value !== vault) return false;
      errorMessage.value = warnings.join(" ") || null;
      return result.status === "committed";
    } catch (error) {
      if (current.value === vault)
        errorMessage.value = "核对改名失败，请先关闭相关标签。" + errorText(error);
      return false;
    } finally {
      busy.value = false;
    }
  }

  /** Retire one explicitly offered unreconcilable rename without touching
   * manuscript files or drafts. The original plan bytes become evidence. */
  async function abandonRename(token: string): Promise<RenameAbandonReceipt | null> {
    const vault = current.value;
    const plan = pendingRename.value;
    if (
      !vault ||
      !plan?.abandon ||
      !token ||
      token !== plan.abandon.token ||
      busy.value ||
      loading.value
    )
      return null;
    ++planRequest;
    busy.value = true;
    const warnings: string[] = [];
    try {
      const result = await records(vault).abandon(token);
      if (current.value !== vault) return null;
      if (result.status === "unconfirmed") {
        await uncertain(vault, "放弃改名", result.message);
        return null;
      }
      if (result.status === "rejected") {
        warnings.push(result.message);
      } else {
        pendingRename.value = null;
        warnings.push("已放弃未完成的改名，原始计划已保留为证据。");
        if (result.value.warning) warnings.push(result.value.warning);
      }
      await reviewPlan(vault, warnings);
      if (current.value !== vault) return null;
      await refresh(vault, warnings);
      if (current.value !== vault) return null;
      errorMessage.value = warnings.join(" ") || null;
      return result.status === "committed" ? result.value : null;
    } catch (error) {
      if (current.value === vault) errorMessage.value = "放弃改名失败：" + errorText(error);
      return null;
    } finally {
      busy.value = false;
    }
  }

  return {
    reviewPlan,
    uncertain,
    actions: {
      async listDrafts() {
        const vault = current.value;
        const catalog = await records(vault).list();
        if (current.value !== vault) throw new Error("书库已切换，请重新核对。");
        return catalog;
      },
      async listRenameAbandons(): Promise<RenameAbandonCatalog> {
        const vault = current.value;
        const catalog = await records(vault).renameAbandons();
        if (current.value !== vault) throw new Error("书库已切换，请重新核对。");
        return catalog;
      },
      async inspectDraft(id: string) {
        const vault = current.value;
        const draft = await records(vault).inspect(id);
        if (current.value !== vault) throw new Error("书库已切换，请重新核对。");
        return draft;
      },
      async refreshPlan() {
        const vault = current.value;
        if (!vault) return;
        const warnings: string[] = [];
        if ((await reviewPlan(vault, warnings)) === "failed" && current.value === vault)
          throw new Error(warnings.join(" "));
      },
      reconcileRename,
      abandonRename,
      acknowledgeUncertain: review,
    },
  };
}
