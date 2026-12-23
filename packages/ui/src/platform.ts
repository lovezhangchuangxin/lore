export type ShellKind = "desktop" | "mobile";

/**
 * Pick the shell by device/platform rather than window width (docs/architecture/frontend.md):
 * desktop platforms always use the PC shell, Android/iOS use the mobile shell.
 * iPadOS 13+ reports a Macintosh user agent, so touch points are checked too.
 */
export function detectShellKind(userAgent?: string, maxTouchPoints?: number): ShellKind {
  const ua = userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  const touchPoints =
    maxTouchPoints ?? (typeof navigator === "undefined" ? 0 : (navigator.maxTouchPoints ?? 0));
  const isIPadOS = /Macintosh/i.test(ua) && touchPoints > 1;
  return /Android|iPhone|iPad|iPod/i.test(ua) || isIPadOS ? "mobile" : "desktop";
}
