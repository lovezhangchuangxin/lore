import type { MockArgs } from "./types";
import type { MockDisk } from "./disk";

// The real commands copy the picked file into the app data directory and
// return its bytes on demand. The mock answers with the brand wordmark subset
// (LXGWWenKai-Brand.woff2, 944 bytes), small enough to inline and real enough
// for headless Chrome to register through FontFace.
const BRAND_WOFF2_BASE64 =
  "d09GMgABAAAAAAOwAA8AAAAABtAAAANcAAGFogAAAAAAAAAAAAAAAAAAAAAAAAAAGyAcQgZgAEwRCAqDJIJzATYCJAMUCwwA" +
  "BCAFhCwHIBckGAwbkgUoHoNte+mUk9S2omxT5A5PRNiSzV6hdV00RuPAg6rFiFaMQlgcSuDQLR7/Pv95+fcFxUuNmRKZqcQU" +
  "8qon+bK2AHdd/Z2AKlwBdGpHuXOmbuq/2IM8eeIJz4FTx/KsqAswgTzLtgbUdR54GAUYUAAepdtkT0El+EkNEZGOaFMBExw4" +
  "Ieup2cXQwwGDgIAJseLpUF0eB719vQg6HWjuFHTW0NMOLkEDumoY6imKgJZbfZFV4KG8MuWADenNDsT4AaXwUGK80uZ2Whni" +
  "ZRuoff8vtDHiCAiQz3IRsEoPFFDBEhYBSzjhYIIeBiNbs14Dgxit3nbrrEn+qCCDZgEdMAFGwCvgHQANQDAYZEVwp6aqspeC" +
  "oFgLyvE5Si9QKmupbLdhfiPhS+eV8yjeUsouHiXzVH6mKrV++VJQIp5jbtsl7TNKMfdcUMo2KnPHvJ5R+cULQg6QeUl5+XL+" +
  "hfxs7nnlQ4da/OzAI/NlJ28OvYwN/glzm3DypXL78twx2WrLFSqH3yvehpJr+cLpyByuot/mFjF0VwmkOd77VgVr+rvDqNtA" +
  "l2mnHj2GpBxbfvfV2kZm2JU1p0gD7zLJnFHu8o01sSmJHiUuB8fuS07rDWlCYl7ETE7RAwvL+2/S4/o0hWJgXaJRnokh6Fpw" +
  "tta/all8w5q2xb2ZhezqtrFr1dEbW2KyE4qe9oy15QeXaiYtUTVPynimg7rlWnuaBmUEFmoEB8myYs1uY5+IEP1KzRTXThwF" +
  "gIA87LF88OVznXH0V31fdgn4+nsc8P3+48If+u+RcIzLBYxhAIH69h9MfnQwWANCn6jXJcbFFVJxhncREZ4TqEJA7x7w8h11" +
  "rgsCRlVikaYPZBkwMGEVJ8wwihazxCSWORLzIjO0hw63nECSXn3GDWjXqs0QFVEQUTD/NRdKJVu5NGVUvGTfIX0GRQoUqFW7" +
  "IW2GNQog6dUtUJcxrUYFysZVyzTrkaVBO2+0ABcErtiGzWGWLs3g8vlMrw7NJN1MMJzeVK8Bg/W4FoQ9hoz6006D/DfuoMDc" +
  "kvft+QvOU6hZq2FdGgyQYaRSzeWE9vizqgQLEEIk7sMoKjnRpqQNaRg/qmdQLZ9X5V/KYCnpMKI7Zg7k/58BUP8GF+ltF/B3" +
  "mbpE7SSRJwA=";

function decode(base64: string): ArrayBuffer {
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer;
}

export function createFontCommands(disk: MockDisk) {
  const { state } = disk;
  return {
    import_font(args: MockArgs) {
      const sourcePath = String(args.sourcePath);
      const bytes = BRAND_WOFF2_BASE64;
      const id = `font-${Object.keys(state.fonts).length + 1}`;
      state.fonts[id] = { fileName: sourcePath.split("/").pop() || "font.ttf", bytes };
      disk.persistDisk();
      return { id, fileName: state.fonts[id]!.fileName, bytes: decode(bytes).byteLength };
    },
    read_font(args: MockArgs) {
      const font = state.fonts[String(args.id)];
      if (!font) throw { code: "not-found", message: "找不到已导入的字体文件。" };
      return decode(font.bytes);
    },
    remove_font(args: MockArgs) {
      const id = String(args.id);
      if (!(id in state.fonts)) return false;
      delete state.fonts[id];
      disk.persistDisk();
      return true;
    },
  };
}
