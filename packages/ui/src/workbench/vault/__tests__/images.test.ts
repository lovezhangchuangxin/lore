import { describe, expect, it, vi } from "vitest";

import { createVaultImages } from "../images";
import { gate } from "../../__tests__/fixtures/setup";

function images() {
  const readImage = vi.fn(async (path: string) => path);
  const vault = { storage: { readImage } };
  const cache = createVaultImages(() => vault);
  return { readImage, cache };
}

describe("vault image resources", () => {
  it("coalesces reads, skips disconnected widgets, and reserves at most two slots", async () => {
    const { readImage, cache } = images();
    const wait = gate();
    readImage.mockImplementation(async (path) => {
      await wait.promise;
      return path;
    });
    const first = cache.read("灯.png", () => false);
    expect(cache.read("灯.png")).toBe(first);
    const second = cache.read("河.png");
    const gone = cache.read("舟.png", () => false);
    const last = cache.read("帆.png");
    await Promise.resolve();
    expect(readImage.mock.calls).toEqual([["灯.png"], ["河.png"]]);
    wait.release();
    expect(await Promise.all([first, second, gone, last])).toEqual([
      "灯.png",
      "河.png",
      null,
      "帆.png",
    ]);
    expect(await cache.read("帆.png")).toBe("帆.png");
    expect(readImage).toHaveBeenCalledTimes(3);
  });
  it("evicts the least recently used image by entry and byte limits", async () => {
    const { readImage, cache } = images();
    for (let i = 0; i < 64; i++) await cache.read(i + ".png");
    await cache.read("0.png");
    await cache.read("64.png");
    await cache.read("0.png");
    await cache.read("1.png");
    expect(readImage).toHaveBeenCalledTimes(66);
    readImage.mockResolvedValue("a".repeat(9 * 1024 * 1024));
    await cache.read("b.jpg");
    await cache.read("c.jpg");
    await cache.read("b.jpg");
    expect(readImage).toHaveBeenCalledTimes(69);
  });
  it("retries errors and invalidates changed files, directories and complete rescans", async () => {
    const { readImage, cache } = images();
    readImage.mockRejectedValueOnce(new Error("missing"));
    expect(await cache.read("目录/图.png")).toBeNull();
    expect(await cache.read("目录/图.png")).toBe("目录/图.png");
    await cache.read("图.png");
    expect(cache.invalidate([{ relPath: "目录/图.md", kind: "modified" }])).toBe(false);
    expect(cache.invalidate([{ relPath: "目录", kind: "deleted" }])).toBe(true);
    await cache.read("目录/图.png");
    await cache.read("图.png");
    expect(readImage).toHaveBeenCalledTimes(4);
    cache.invalidate();
    await cache.read("图.png");
    expect(readImage).toHaveBeenCalledTimes(5);
  });
  it("keeps revisions independent, including for directories with a Markdown suffix", async () => {
    const { cache, readImage } = images();
    const paths = ["资料.md/水.png", "资料.md/灯.jpg", "资料.md2/灯.jpg"];
    await Promise.all(paths.map((path) => cache.read(path)));
    expect(paths.map(cache.revision)).toEqual([0, 0, 0]);
    expect(cache.invalidate([{ relPath: "资料.md/水.png", kind: "modified" }])).toBe(true);
    expect(paths.map(cache.revision)).toEqual([1, 0, 0]);
    expect(cache.invalidate([{ relPath: "资料.md", kind: "deleted" }])).toBe(true);
    expect(paths.map(cache.revision)).toEqual([2, 2, 0]);
    await Promise.all(paths.map((path) => cache.read(path)));
    expect(readImage).toHaveBeenCalledTimes(5);
  });
  it("ignores a late read after an invalidation or a same-path reattachment", async () => {
    const wait = gate();
    const old = {
      storage: {
        readImage: async () => {
          await wait.promise;
          return "旧图";
        },
      },
    };
    let current = old;
    const cache = createVaultImages(() => current);
    const first = cache.read("桥.jpg");
    await Promise.resolve();
    cache.invalidate([{ relPath: "桥.jpg", kind: "modified" }]);
    const second = cache.read("桥.jpg");
    await Promise.resolve();
    current = { storage: { readImage: async () => "新图" } };
    cache.invalidate();
    const next = cache.read("桥.jpg");
    wait.release();
    expect(await Promise.all([first, second, next])).toEqual([null, null, "新图"]);
    expect(await cache.read("桥.jpg")).toBe("新图");
  });
});
