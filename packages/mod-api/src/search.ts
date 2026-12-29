import type { EditorViewKind } from "./editor";
import type { LocalizedText } from "./schemas";

export interface SearchOptions {
  readonly scope?: "vault" | "book" | "earlier";
  readonly kind?: EditorViewKind;
  readonly matchCase?: boolean;
  /** Page by matching files. Restrict to one file to page within it. */
  readonly path?: string;
  readonly skipFiles?: number;
  readonly skipHits?: number;
  readonly signal?: AbortSignal;
}

/** Pass the original immutable object to navigation.reveal. Its identity
 * belongs to this vault attachment and confirmed source version. */
export interface SearchMatch {
  readonly path: string;
  readonly kind: EditorViewKind;
  readonly paragraph: number;
  readonly before: string;
  readonly matched: string;
  readonly after: string;
}
export interface SearchResponse {
  readonly total: number;
  readonly fileCount: number;
  readonly incomplete: boolean;
  readonly groups: readonly {
    readonly path: string;
    readonly count: number;
    readonly hits: readonly SearchMatch[];
  }[];
}
export interface SearchSuggestion {
  readonly label: string;
  readonly match: SearchMatch;
}
export interface SearchProvider {
  readonly id: string;
  readonly title: LocalizedText;
  /** Explicitly selected by the user, separate from literal and earlier search. */
  run(
    query: string,
    signal: AbortSignal,
  ): readonly SearchSuggestion[] | Promise<readonly SearchSuggestion[]>;
}
export interface SearchApi {
  query(text: string, options?: SearchOptions): Promise<SearchResponse>;
  registerSource(provider: SearchProvider): () => void;
}
export interface NavigationApi {
  reveal(match: SearchMatch): Promise<boolean>;
  open(path: string): Promise<boolean>;
  back(): Promise<boolean>;
  forward(): Promise<boolean>;
  returnToOrigin(): Promise<boolean>;
}

declare module "cordis" {
  interface Context {
    search: SearchApi;
    navigation: NavigationApi;
  }
}
