import type { AttachedVault, VaultState } from "./vault-state";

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

const known =
  /^1:[a-zA-Z0-9-]+:(新建书|新建目录|新建文档|新建章节|新建卷|导入书|导入文档|重命名|修改章节标题|删除|删除草稿|草稿另存|另存为文档)$/u;

export function reviewAction(value: string | null): string | null {
  return value === null ? null : (known.exec(value)?.[1] ?? null);
}

/** A draft export stays available when an unrelated rename or operation is
 * awaiting review. A lost export receipt or an unknown marker still blocks. */
export function draftExportAllowed(state: {
  operationUncertain: { readonly value: boolean };
  pendingRename: { readonly value: unknown | null };
  reviewToken: { readonly value: string | null };
}): boolean {
  if (!state.operationUncertain.value) return true;
  return (
    state.pendingRename.value !== null &&
    reviewAction(state.reviewToken.value) !== null &&
    reviewAction(state.reviewToken.value) !== "草稿另存"
  );
}

export function restoreReview(state: VaultState, vault: AttachedVault): void {
  const value = readReview(vault);
  if (value === null) return;
  state.reviewToken.value = value;
  const action = known.exec(value)?.[1];
  state.operationUncertain.value = true;
  state.needsReview.value = action
    ? "上次" + action + "未收到完整回执，请核对书库和恢复记录。"
    : "存在无法识别的书库操作提示，原件已保留。请核对书库和恢复记录。";
}

export function beginReview(vault: AttachedVault, action: string) {
  const name = key(vault);
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(16).padStart(8, "0"),
  ).join("");
  const value = "1:" + id + ":" + action;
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
  if (expected === null || !known.test(expected) || readReview(vault) !== expected) return;
  const name = key(vault);
  if (pending.get(name)?.value === expected) pending.delete(name);
  try {
    if (localStorage.getItem(name) === expected) localStorage.removeItem(name);
  } catch {
    // A surviving hint asks for verification again. It cannot replay a request.
  }
}
