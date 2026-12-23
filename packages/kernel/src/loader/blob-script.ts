/** Keep source maps out of Blob scripts (relative URLs cannot resolve) and name the script. */
export function prepareModScript(script: string, id: string): string {
  const withoutSourceMap = script.replace(/^\/\/# sourceMappingURL=.*$/gm, "");
  return `${withoutSourceMap}\n//# sourceURL=lore-mod/${encodeURIComponent(id)}.js\n`;
}

export async function executeBlobScript(script: string, id: string): Promise<void> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof Blob === "undefined"
  ) {
    throw new Error("no WebView DOM available to execute Mod scripts");
  }
  const blob = new Blob([script], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  let scriptError: Error | null = null;
  const onWindowError =
    typeof window === "undefined"
      ? null
      : (event: ErrorEvent) => {
          scriptError =
            event.error instanceof Error
              ? event.error
              : new Error(event.message || `failed to execute Mod script: ${id}`);
        };
  if (onWindowError !== null) {
    window.addEventListener("error", onWindowError);
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const element = document.createElement("script");
      element.async = true;
      element.dataset.loreMod = id;
      element.addEventListener(
        "load",
        () => {
          element.remove();
          resolve();
        },
        { once: true },
      );
      element.addEventListener(
        "error",
        () => {
          element.remove();
          reject(scriptError ?? new Error(`failed to execute Mod script: ${id}`));
        },
        { once: true },
      );
      element.src = url;
      document.head.append(element);
    });
  } finally {
    if (onWindowError !== null) {
      window.removeEventListener("error", onWindowError);
    }
    URL.revokeObjectURL(url);
  }
}
