import { describe, expect, it } from "vitest";

import { decodeOpenChapterFrame as decode } from "../bridge";
import { HostError } from "../errors";
import { buildFrame, validHeader } from "./fixtures/open-file";

const decodeOpenChapterFrame = (frame: ArrayBuffer | Uint8Array) => decode(frame, "frame-id");

describe("decodeOpenChapterFrame", () => {
  it("decodes the header and UTF-8 body", () => {
    const frame = buildFrame(validHeader, "正文");
    expect(decodeOpenChapterFrame(frame)).toEqual({
      meta: validHeader,
      content: "正文",
    });
  });

  it("keeps a leading text marker and rejects malformed body bytes", () => {
    const frame = buildFrame(validHeader, "\ufeff正文");
    expect(decodeOpenChapterFrame(frame).content).toBe("\ufeff正文");
    new Uint8Array(frame)[frame.byteLength - 1] = 255;
    expect(() => decodeOpenChapterFrame(frame)).toThrow(HostError);
  });

  it("keeps the opaque provider object identity and rejects malformed identities", () => {
    const meta = { ...validHeader, providerIdentity: "provider:123" };
    expect(decodeOpenChapterFrame(buildFrame(meta, "正文")).meta).toEqual(meta);
    for (const providerIdentity of [null, "", 42]) {
      expect(() =>
        decodeOpenChapterFrame(buildFrame({ ...meta, providerIdentity }, "正文")),
      ).toThrow(HostError);
    }
  });

  it("rejects truncated frames", () => {
    expect(() => decodeOpenChapterFrame(new ArrayBuffer(2))).toThrow(HostError);
  });

  it("rejects out-of-range header lengths", () => {
    const frame = new Uint8Array(8);
    new DataView(frame.buffer).setUint32(0, 100, true);
    expect(() => decodeOpenChapterFrame(frame)).toThrow(/header length/);
  });

  it("rejects a missing or unknown document kind", () => {
    const { kind: _kind, ...withoutKind } = validHeader;
    expect(() => decodeOpenChapterFrame(buildFrame(withoutKind, "正文"))).toThrow(
      /missing or invalid fields/,
    );
    expect(() =>
      decodeOpenChapterFrame(buildFrame({ ...validHeader, kind: "unknown" }, "正文")),
    ).toThrow(/missing or invalid fields/);
  });

  it("rejects malformed headers", () => {
    const badJson = new Uint8Array([4, 0, 0, 0, 0x7b, 0x7b, 0x7b, 0x7b]);
    expect(() => decodeOpenChapterFrame(badJson)).toThrow(/invalid chapter header/);
    const missingFields = buildFrame({ relPath: "x" }, "body");
    expect(() => decodeOpenChapterFrame(missingFields)).toThrow(/missing or invalid fields/);
  });
});
