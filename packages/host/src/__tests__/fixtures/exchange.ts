import type { Request } from "../../generated/Request";
import { textHash } from "../../protocol";

// Keep the mocked operation independent of transport ids. Frames must still
// pass the real decoder, including the original size and digest fields.
export function mockExchange(perform: (name: string, args: unknown) => Promise<unknown>) {
  return async (
    name: string,
    {
      request,
      requestId,
      ...args
    }: { request?: Request; requestId?: string; [key: string]: unknown },
  ) => {
    const result = await perform(name, args);
    if (requestId) {
      const bytes = new Uint8Array(result as ArrayBuffer);
      const size = new DataView(bytes.buffer).getUint32(0, true);
      const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size)));
      const body = bytes.subarray(4 + size);
      const meta = new TextEncoder().encode(JSON.stringify({ ...header, requestId }));
      const frame = new Uint8Array(4 + meta.length + body.length);
      new DataView(frame.buffer).setUint32(0, meta.length, true);
      frame.set(meta, 4);
      frame.set(body, 4 + meta.length);
      return frame;
    }
    if (!request) return result;
    const change = args.change as { content?: unknown } | undefined;
    const submitted =
      typeof args.content === "string"
        ? args.content
        : typeof change?.content === "string"
          ? change.content
          : null;
    if (
      !/^[a-f0-9]{32}$/.test(request.id) ||
      request.contentHash !== (submitted === null ? null : textHash(submitted))
    )
      throw new Error("Invalid submission");
    return { requestId: request.id, relPath: args.relPath ?? null, result };
  };
}
