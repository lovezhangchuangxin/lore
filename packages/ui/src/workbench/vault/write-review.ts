import type { VaultMutation } from "@loreapp/host";
import type { AttachedVault, VaultState } from "./state";

// A best-effort reminder across WebView restarts. It carries no content and
// never authorizes a write or recovery. The host's intent remains authoritative.
const key = (vault: AttachedVault) => "lore.write-review." + vault.id;
const pending = new Map<string, { value: string; persisted: boolean }>();

export function readReview(vault: AttachedVault): string | null {
  const name = key(vault);
  const cached = pending.get(name);
  try {
    const value = localStorage.getItem(name);
    if (value !== null) return value;
    if (cached?.persisted) pending.delete(name);
    return cached && !cached.persisted ? cached.value : null;
  } catch {
    return cached?.value ?? null;
  }
}

export const mutationLabels = {
  createBook: "新建书",
  createVolume: "新建卷",
  createChapter: "新建章节",
  createDocument: "新建文档",
  createDirectory: "新建目录",
  importBook: "导入书",
  importDocument: "导入文档",
  rename: "重命名",
  retitle: "修改章节标题",
  delete: "删除",
  saveDraftAs: "草稿另存",
  discardDraft: "删除草稿",
  saveDocumentAs: "另存为文档",
} as const satisfies Record<VaultMutation["kind"], string>;

const known: ReadonlySet<string> = new Set(Object.values(mutationLabels));

function reviewAction(value: string | null): string | null {
  const name = value?.match(/^1:[a-zA-Z0-9-]+:(.+)$/u)?.[1];
  return name && known.has(name) ? name : null;
}

/** A draft export stays available when an unrelated rename or operation is
 * awaiting review. A lost export receipt or an unknown marker still blocks. */
export function draftExportAllowed(state: {
  operationUncertain: { readonly value: boolean };
  pendingRename: { readonly value: unknown | null };
  reviewToken: { readonly value: string | null };
}): boolean {
  if (!state.operationUncertain.value) return true;
  const action = reviewAction(state.reviewToken.value);
  return (
    state.pendingRename.value !== null && action !== null && action !== mutationLabels.saveDraftAs
  );
}

export function restoreReview(state: VaultState, vault: AttachedVault): void {
  const value = readReview(vault);
  if (value === null) return;
  state.reviewToken.value = value;
  const action = reviewAction(value);
  state.operationUncertain.value = true;
  state.needsReview.value = action
    ? "上次" + action + "未收到完整回执，请核对书库和恢复记录。"
    : "存在无法识别的书库操作提示，原件已保留。请核对书库和恢复记录。";
}

export function beginReview(vault: AttachedVault, kind: VaultMutation["kind"]) {
  const name = key(vault);
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(16).padStart(8, "0"),
  ).join("");
  const value = "1:" + id + ":" + mutationLabels[kind];
  if (readReview(vault) !== null) throw new Error("上次操作结果有待核对。");
  let persisted = false;
  try {
    localStorage.setItem(name, value);
    persisted = true;
  } catch {
    // The in-memory barrier still applies when WebView storage is unavailable.
  }
  pending.set(name, { value, persisted });
  return value;
}

export function finishReview(vault: AttachedVault, expected: string | null): void {
  if (expected === null || !reviewAction(expected) || readReview(vault) !== expected) return;
  const name = key(vault);
  if (pending.get(name)?.value === expected) pending.delete(name);
  try {
    if (localStorage.getItem(name) === expected) localStorage.removeItem(name);
  } catch {
    // A surviving hint asks for verification again. It cannot replay a request.
  }
}
