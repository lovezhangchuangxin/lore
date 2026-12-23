import * as CMLanguage from "@codemirror/language";
import * as CMState from "@codemirror/state";
import * as CMView from "@codemirror/view";

/**
 * CodeMirror module identities shared with Mods through the host module table
 * (ADR-0008, ADR-0011). These are the same module instances the editor kernel uses.
 */
export const CODEMIRROR_SHARED_MODULES: Readonly<Record<string, unknown>> = {
  "@codemirror/state": CMState,
  "@codemirror/view": CMView,
  "@codemirror/language": CMLanguage,
};
