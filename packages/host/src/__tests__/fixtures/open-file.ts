import { digest } from "../../protocol";

export function buildFrame(header: unknown, content: string): ArrayBuffer {
  const encoder = new TextEncoder();
  const contentBytes = encoder.encode(content);
  const headerBytes = encoder.encode(
    JSON.stringify({
      requestId: "frame-id",
      bodyBytes: contentBytes.length,
      bodyHash: digest(contentBytes),
      ...(header as object),
    }),
  );
  const frame = new Uint8Array(4 + headerBytes.length + contentBytes.length);
  new DataView(frame.buffer).setUint32(0, headerBytes.length, true);
  frame.set(headerBytes, 4);
  frame.set(contentBytes, 4 + headerBytes.length);
  return frame.buffer;
}

export const validHeader = {
  relPath: "示例书/正文/第1章.md",
  kind: "chapter",
  encoding: "UTF-8",
  newline: "lf",
  bom: false,
  lossy: false,
  mtimeMs: 1000,
  hash: "a".repeat(64),
};
