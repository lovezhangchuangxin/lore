import type { VaultStorage } from "@loreapp/host";
import type { ExternalChange } from "@loreapp/kernel";

import { pathsOverlap } from "../tree";

// Data URLs are ASCII. Keep at most 16 MiB of encoded data, regardless of
// how many times the same file appears in the document or on other tabs.
const maxBytes = 16 * 1024 * 1024;
const maxEntries = 64;
const maxConcurrent = 2;

type Reader = { readonly storage: Pick<VaultStorage, "readImage"> };
type Request = { result: Promise<string | null>; consumers: (() => boolean)[] };

/** The SAF provider also services saves. Coalesce identical reads, bound the
 * IPC queue, and skip widgets that scrolled away before their turn. */
export function createVaultImages(current: () => Reader | null) {
  const cached = new Map<string, string>();
  const pending = new Map<string, Request>();
  const waiting: (() => void)[] = [];
  let available = maxConcurrent;
  let bytes = 0;
  // Keep invalidation metadata for failed and evicted reads, which can still
  // have live widgets. Fall back to a full refresh on the next notification
  // if a session visits more distinct images than we track.
  const versions = new Map<string, number>();
  let overflow = false;
  let generation = 0;
  function revision(path: string): number {
    if (!versions.has(path)) {
      if (versions.size >= 512) overflow = true;
      else versions.set(path, generation);
    }
    return versions.get(path) ?? generation;
  }

  function remove(path: string) {
    bytes -= cached.get(path)?.length ?? 0;
    cached.delete(path);
  }

  function read(path: string, needed: () => boolean = () => true): Promise<string | null> {
    const vault = current();
    if (!vault) return Promise.resolve(null);
    revision(path);
    const hit = cached.get(path);
    if (hit !== undefined) {
      cached.delete(path);
      cached.set(path, hit);
      return Promise.resolve(hit);
    }
    const previous = pending.get(path);
    if (previous) {
      previous.consumers.push(needed);
      return previous.result;
    }
    const consumers = [needed];
    const valid = (): boolean => current() === vault && pending.get(path)?.result === result;
    // Start in a microtask after CodeMirror attaches the new widget to the DOM.
    const result = Promise.resolve().then(async () => {
      if (available > 0) available--;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        if (!valid() || !consumers.some((test) => test())) return null;
        const data = await vault.storage.readImage(path);
        if (!valid()) return null;
        cached.set(path, data);
        bytes += data.length;
        while (bytes > maxBytes || cached.size > maxEntries) remove(cached.keys().next().value!);
        return data;
      } catch {
        // The widget keeps its alternate text. A later visit can retry.
        return null;
      } finally {
        if (pending.get(path)?.result === result) pending.delete(path);
        const next = waiting.shift();
        if (next) next();
        else available++;
      }
    });
    pending.set(path, { result, consumers });
    return result;
  }

  function invalidate(changes?: readonly ExternalChange[]): boolean {
    if (!changes) {
      cached.clear();
      pending.clear();
      bytes = 0;
    } else {
      if (!changes.length) return false;
      const affected = (path: string) =>
        changes.some((change) => pathsOverlap(path, change.relPath));
      for (const path of cached.keys()) if (affected(path)) remove(path);
      for (const path of pending.keys()) if (affected(path)) pending.delete(path);
      if (!overflow) {
        const changed = Array.from(versions.keys()).filter(affected);
        if (!changed.length) return false;
        generation++;
        for (const path of changed) versions.set(path, generation);
        return true;
      }
    }
    generation++;
    versions.clear();
    overflow = false;
    return true;
  }

  return { read, invalidate, revision };
}
