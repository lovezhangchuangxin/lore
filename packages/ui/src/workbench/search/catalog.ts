import type { DirectorySummary, DocumentSummary, VaultTree } from "@loreapp/host";

export interface Destination {
  readonly path: string;
  readonly title: string;
  readonly kind: "chapter" | "document" | "book" | "volume" | "folder";
  readonly book?: string;
  readonly volume?: string;
  readonly position?: number;
  readonly entryKey: string;
}

export type SearchFile = Destination & { kind: "chapter" | "document" };
export function isFile(entry: Destination): entry is SearchFile {
  return entry.kind === "chapter" || entry.kind === "document";
}

/** Keep tree order. In particular, volume-less chapters and extras count towards position. */
export function catalog(tree: VaultTree | null): Destination[] {
  const result: Destination[] = [];
  if (!tree) return result;
  function documents(
    files: readonly DocumentSummary[],
    dirs: readonly DirectorySummary[],
    book?: string,
  ) {
    for (const dir of dirs) {
      result.push({
        kind: "folder",
        path: dir.relPath,
        title: dir.name,
        entryKey: dir.entryKey,
        book,
      });
      documents(dir.documents, dir.directories, book);
    }
    for (const file of files)
      result.push({
        kind: "document",
        path: file.relPath,
        title: file.title,
        entryKey: file.entryKey,
        book,
      });
  }
  for (const item of tree.books) {
    const book = item.relPath;
    result.push({ kind: "book", path: book, title: item.name, entryKey: item.entryKey, book });
    let position = 0;
    const addChapter = (file: DocumentSummary, volume?: string) => {
      result.push({
        kind: "chapter",
        path: file.relPath,
        title: file.title,
        entryKey: file.entryKey,
        book,
        volume,
        position: ++position,
      });
    };
    for (const file of item.chapters) addChapter(file);
    for (const volume of item.volumes) {
      result.push({
        kind: "volume",
        path: volume.relPath,
        title: volume.name,
        entryKey: volume.entryKey,
        book,
        volume: volume.relPath,
      });
      for (const file of volume.chapters) addChapter(file, volume.relPath);
    }
    documents(item.documents, item.directories, book);
  }
  documents(tree.documents, tree.directories);
  return result;
}

/** Mirror lore-core::path::parse_numeral for a directory already in memory. */
export function numeral(input: string): number | null {
  if (!input) return null;
  let total = 0,
    section = 0,
    digits = 0;
  for (const c of input.normalize("NFKC")) {
    const value = "零一二三四五六七八九".indexOf(c);
    if (value >= 0 || /[0-9〇两]/.test(c))
      digits = digits * 10 + (value >= 0 ? value : c === "两" ? 2 : c === "〇" ? 0 : Number(c));
    else {
      if (c === "万") section = (section + digits) * 10000;
      else if (c === "亿") {
        total = (total + section + digits) * 100000000;
        section = 0;
      } else if (c === "十" || c === "百" || c === "千")
        section += Math.max(1, digits) * { 十: 10, 百: 100, 千: 1000 }[c];
      else return null;
      digits = 0;
    }
  }
  const n = total + section + digits;
  return Number.isSafeInteger(n) ? n : null;
}

const chapter = /^第?\s*([0-9〇零一二两三四五六七八九十百千万亿]+)\s*[章节回话]/u;
const volume = /^第?\s*([0-9〇零一二两三四五六七八九十百千万亿]+)\s*卷/u;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();

function chapterQuery(q: string) {
  const parts = q.split("/");
  const label = q.match(volume);
  let bookVolume: number | null = null;
  if (parts.length === 2) {
    bookVolume = numeral(parts[0]!.trim());
    if (bookVolume === null) return null;
    q = parts[1]!.trim();
  } else if (label) {
    bookVolume = numeral(label[1]!);
    q = q.slice(label[0].length).trim();
  }
  const number = numeral(q.replace(/^第\s*/, "").replace(/\s*[章节回话]$/, ""));
  return number === null ? null : { volume: bookVolume, number };
}

export interface JumpOptions {
  readonly current?: Destination;
  readonly recent: readonly string[];
  readonly titles: ReadonlyMap<string, string>;
  readonly folder?: string;
  readonly ordinal?: boolean;
}

/** Rank before slicing for display. Sorting is stable within each relevance tier. */
export function jumpMatches(
  entries: readonly Destination[],
  input: string,
  options: JumpOptions,
): Destination[] {
  const q = normalize(input);
  const current = options.current;
  const number = chapterQuery(q);
  const recent = new Map(options.recent.map((path, i) => [path, i]));
  const matches: { entry: Destination; rank: number; context: number; recency: number }[] = [];
  for (const candidate of entries) {
    if (options.folder && !candidate.path.startsWith(options.folder + "/")) continue;
    const title = options.titles.get(candidate.path) || candidate.title;
    const entry = title === candidate.title ? candidate : { ...candidate, title };
    let rank = 0;
    if (options.ordinal) {
      if (
        !entry.position ||
        !current?.book ||
        entry.book !== current.book ||
        (q && entry.position !== number?.number)
      )
        continue;
    } else if (q) {
      let display = normalize(title);
      const path = normalize(entry.path);
      const filename = path.slice(path.lastIndexOf("/") + 1);
      let file = filename.replace(/\.md$/, "");
      const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      let numeric = 0;
      if (number && entry.kind === "chapter") {
        const label = normalize(entry.volume?.split("/").at(-1) ?? "");
        const vol = label.match(volume)?.[1] ?? label;
        if (number.volume === null || numeral(vol) === number.volume) {
          if (numeral(display.match(chapter)?.[1] ?? "") === number.number) numeric = 2;
          else if (numeral(file.match(chapter)?.[1] ?? "") === number.number) numeric = 1;
        }
        // 第112章 must not appear just because it contains 12. Its subtitle can still match.
        display = display.replace(chapter, "");
        file = file.replace(chapter, "");
      }
      if (numeric === 2) rank = 0;
      else if (numeric === 1 || display === q || file === q || path === q) rank = 1;
      else if (display.startsWith(q) || file.startsWith(q)) rank = 2;
      else if (display.includes(q) || file.includes(q) || (!number && filename.includes(q)))
        rank = 3;
      else if (q.includes("/") ? path.includes(q) : !number && folder.includes(q)) rank = 4;
      else continue;
    }
    const context =
      entry.book && entry.book === current?.book ? (entry.volume === current.volume ? 0 : 1) : 2;
    matches.push({ entry, rank, context, recency: recent.get(entry.path) ?? Infinity });
  }
  if (!options.ordinal)
    matches.sort(
      (a, b) =>
        a.rank - b.rank ||
        (q ? a.context - b.context : 0) ||
        a.recency - b.recency ||
        a.context - b.context,
    );
  return matches.map((x) => x.entry);
}
