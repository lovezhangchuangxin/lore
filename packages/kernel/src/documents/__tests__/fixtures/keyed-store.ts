import { createStore, hashOf, recoveryOf } from "./recovery-store";

export const id = "笔记.md";
export const original = { mtimeMs: 1000, hash: hashOf("原文"), fileKey: "first" };

export function keyedStore(withDraft = false) {
  const store = createStore({ [id]: { content: "原文" } }, withDraft ? { [id]: recoveryOf() } : {});
  if (withDraft) store.baselines.set(id, original);
  let key = original.fileKey;
  const open = store.open;
  const save = store.save;
  store.open = async (rel) => ({ ...(await open(rel)), kind: "document", fileKey: key });
  store.save = async (input) => {
    const version = await save(input);
    key += "-next";
    return { ...version, fileKey: key };
  };
  return {
    store,
    replace: (next: string) => {
      key = next;
    },
  };
}
