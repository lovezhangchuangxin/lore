import type {
  SearchBatch,
  SearchPage,
  SearchRequest,
  SearchText,
} from "../../../packages/host/src/index";
import { projectText } from "../../../packages/editor-kernel/src/search/projection";
import { occurrences } from "../../../packages/editor-kernel/src/search/matching";
import type { MockArgs } from "./types";
import { digest, encoder } from "./files";
import { isChapterPath, type MockDisk } from "./disk";
import { SECOND_VAULT } from "./books";

// Exercise the real worker and IPC pagination contract. Native search and
// persisted cache behavior are covered independently by lore-index tests.
export function createSearchCommands({ state, tree, files, contentAt }: MockDisk) {
  const rows = new Map<string, SearchText>();
  return {
    async search_index(args: MockArgs) {
      const root = String(args.vaultPath);
      const projected = args.projected as SearchText[];
      const result: SearchBatch = { ready: [], pending: [], failed: [], warning: null };
      for (const path of [...(args.paths as string[]), ...projected.map((p) => p.path)]) {
        const file = files[path];
        if (!file || state.deleted.includes(path)) {
          result.failed.push(path);
          continue;
        }
        const base =
          root === SECOND_VAULT
            ? file.content.replace("正文第一行。", "另一个书库的同一章。")
            : file.content;
        const text = contentAt(root, path, base);
        const version = await digest(encoder.encode(text));
        const key = root + "\n" + path;
        const row = projected.find((p) => p.path === path);
        if (
          isChapterPath(path) &&
          tree.books.some((b: { relPath: string }) => path.startsWith(b.relPath + "/"))
        ) {
          rows.set(key, { path, version, text: projectText(text, "chapter").text });
        } else if (row?.version === version) rows.set(key, row);
        else if (row) {
          result.failed.push(path);
          continue;
        } else if (rows.get(key)?.version !== version) {
          result.pending.push({ path, version, text });
          continue;
        }
        result.ready.push({ path, version });
      }
      return result;
    },
    search_query(args: MockArgs) {
      const q = args.query as SearchRequest;
      const result: SearchPage = { total: 0, fileCount: 0, groups: [], missing: [] };
      const size = q.expanded ? 350 : 28;
      for (const { path, version, overlay, until } of q.files) {
        const row = rows.get(String(args.vaultPath) + "\n" + path);
        const body = overlay ?? (row?.version === version ? row.text : null);
        if (body === null) {
          result.missing.push(path);
          continue;
        }
        const text = body.slice(0, until);
        const offsets = occurrences(text, q.query, q.matchCase);
        if (!offsets.length) continue;
        if (q.reverse) offsets.reverse();
        result.total += offsets.length;
        if (result.fileCount++ < q.skipFiles || result.groups.length >= q.fileLimit) continue;
        const hits = offsets.slice(q.skipHits, q.skipHits + q.hitLimit).map((offset) => {
          const end = offset + q.query.length;
          return {
            offset,
            paragraph: text.slice(0, offset).split("\n").length,
            before: Array.from(text.slice(0, offset)).slice(-size).join(""),
            matched: text.slice(offset, end),
            after: Array.from(text.slice(end)).slice(0, size).join(""),
          };
        });
        result.groups.push({ path, version, hits, count: offsets.length });
      }
      return result;
    },
  };
}
