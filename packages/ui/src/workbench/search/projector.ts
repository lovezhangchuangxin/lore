import type { SearchText } from "@loreapp/host";

type Response = { projected: SearchText[]; failed: string[] };
export function createProjector() {
  let worker: Worker | undefined;
  let seq = 0;
  const waiting = new Map<number, { finish: (value: Response) => void; cancel: () => void }>();
  function stop() {
    worker?.terminate();
    worker = undefined;
    for (const item of waiting.values()) item.cancel();
    waiting.clear();
  }
  function project(files: SearchText[]) {
    return new Promise<Response>((resolve, reject) => {
      if (!worker) {
        worker = new Worker(new URL("./projection.worker.ts", import.meta.url), { type: "module" });
        worker.addEventListener("message", ({ data }: MessageEvent<Response & { id: number }>) => {
          waiting.get(data.id)?.finish(data);
          waiting.delete(data.id);
        });
        worker.addEventListener("error", stop);
        worker.addEventListener("messageerror", stop);
      }
      const id = ++seq;
      worker.postMessage({ id, files }, []);
      waiting.set(id, {
        finish: resolve,
        cancel: () => reject(new Error("文档排版解析中断，请重试。")),
      });
    });
  }
  return { project, stop };
}
