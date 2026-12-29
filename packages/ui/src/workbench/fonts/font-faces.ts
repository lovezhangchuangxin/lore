/** Registers font bytes with the WebView for the rest of the session. */
export interface FontFaces {
  register(family: string, bytes: Uint8Array): Promise<void>;
}

/**
 * The WebView's own registry. The bytes are handed over directly, so no URL
 * is fetched and the page's CSP stays as it is. `display: swap`
 * lets text show in the fallback font until the new one is ready.
 */
export function webFontFaces(target: Pick<Document, "fonts"> | null = safeDocument()): FontFaces {
  return {
    async register(family, bytes) {
      if (target === null) throw new Error("this WebView cannot register fonts");
      const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer, { display: "swap" });
      await face.load();
      target.fonts.add(face);
    },
  };
}

function safeDocument(): Pick<Document, "fonts"> | null {
  return typeof document === "undefined" ? null : document;
}
