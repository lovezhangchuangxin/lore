import type { Platform } from "@loreapp/mod-api";

export type ShellKind = "desktop" | "mobile";

/**
 * The platform the WebView runs on, read from the user agent. iPadOS 13+
 * reports a Macintosh user agent, so touch points are checked too.
 */
export function detectPlatform(userAgent?: string, maxTouchPoints?: number): Platform {
  const ua = userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  const touchPoints =
    maxTouchPoints ?? (typeof navigator === "undefined" ? 0 : (navigator.maxTouchPoints ?? 0));
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return "ios";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  if (/Windows/i.test(ua)) return "windows";
  return "linux";
}

/**
 * Pick the shell by device/platform rather than window width (docs/architecture/frontend.md):
 * desktop platforms always use the PC shell, Android/iOS use the mobile shell.
 */
export function detectShellKind(userAgent?: string, maxTouchPoints?: number): ShellKind {
  const platform = detectPlatform(userAgent, maxTouchPoints);
  return platform === "android" || platform === "ios" ? "mobile" : "desktop";
}
