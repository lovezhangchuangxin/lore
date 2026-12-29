// Only ordinary, changed Markdown needs Lezer. Avoid loading the editor DOM
// or Vue in this worker, and never send its source maps back to the UI.
import { projectText } from "@loreapp/editor-kernel/projection";
import type { SearchText } from "@loreapp/host";

const port = self as unknown as Pick<Worker, "addEventListener" | "postMessage">;
port.addEventListener("message", ({ data }: MessageEvent<{ id: number; files: SearchText[] }>) => {
  const projected: SearchText[] = [];
  const failed: string[] = [];
  for (const file of data.files) {
    try {
      projected.push({ ...file, text: projectText(file.text, "document").text });
    } catch {
      failed.push(file.path);
    }
  }
  port.postMessage({ id: data.id, projected, failed }, []);
});
