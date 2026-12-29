import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { HostError } from "./errors";
import type { Request } from "./generated/Request";
import type { Reply } from "./generated/Reply";

export type Call = <T>(command: string, args: Record<string, unknown>) => Promise<T>;
export const requestId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
export const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
export const textHash = (content: string) => digest(new TextEncoder().encode(content));

/** The bytes of a raw IPC response, in whichever shape the runtime delivered them. */
export function responseBytes(data: ArrayBuffer | Uint8Array | number[]): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  if (
    !Array.isArray(data) ||
    !data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  )
    throw new HostError("protocol", "invalid document bytes");
  return new Uint8Array(data).buffer;
}

/** Scope a response to exactly one dispatch, including a refusal before commit.
 * Never turn a stale or missing response into permission to replay a write. */
export async function exchange<T>(
  call: Call,
  command:
    | "save_file"
    | "mutate_vault"
    | "reconcile_rename"
    | "abandon_rename"
    | "read_recovery"
    | "write_recovery"
    | "clear_recovery",
  args: Record<string, unknown>,
  contentHash = typeof args.content === "string" ? textHash(args.content) : null,
): Promise<T> {
  const id = requestId();
  const target = args.relPath ?? null;
  const request: Request = { id, contentHash };
  const reply = await call<Reply<T>>(command, { ...args, request });
  if (reply?.requestId !== id || reply.relPath !== target)
    throw new HostError(
      command === "read_recovery" ? "protocol" : "unconfirmed",
      "请求或目标与回执不匹配，请重新核对。",
    );
  return reply.result;
}
