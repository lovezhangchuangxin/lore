import { describe, expect, it } from "vitest";

import { detectPlatform, detectShellKind } from "../platform";

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; HyperOS 1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const LINUX =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

describe("detectPlatform", () => {
  it("names the five platforms", () => {
    expect(detectPlatform(MAC)).toBe("macos");
    expect(detectPlatform(WINDOWS)).toBe("windows");
    expect(detectPlatform(LINUX)).toBe("linux");
    expect(detectPlatform(ANDROID)).toBe("android");
    expect(detectPlatform(IPHONE)).toBe("ios");
    expect(detectPlatform(IPAD)).toBe("ios");
    expect(detectPlatform("")).toBe("linux");
  });

  it("tells an iPad from a Mac by its touch points", () => {
    expect(detectPlatform(MAC, 5)).toBe("ios");
    expect(detectPlatform(MAC, 1)).toBe("macos");
  });
});

describe("detectShellKind", () => {
  it("gives Android and iOS the mobile shell and everything else the desktop shell", () => {
    expect(detectShellKind(ANDROID)).toBe("mobile");
    expect(detectShellKind(IPHONE)).toBe("mobile");
    expect(detectShellKind(IPAD)).toBe("mobile");
    expect(detectShellKind(MAC, 5)).toBe("mobile");
    expect(detectShellKind(MAC)).toBe("desktop");
    expect(detectShellKind(WINDOWS)).toBe("desktop");
    expect(detectShellKind(LINUX)).toBe("desktop");
    expect(detectShellKind("")).toBe("desktop");
  });
});
