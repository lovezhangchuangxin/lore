// Run only against the isolated debug WebView. See docs/development/spikes/2026-12-26-android-saf.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";

const installId = process.env.LORE_TEST_INSTALL_ID;
if (installId !== undefined) assert.match(installId, /^[a-z0-9]{6,24}$/);
const pkg = "app.lore.desktop.saf1226" + (installId ? ".test" + installId : "");
const vaultPath = process.env.SAF_PATH;
const [op = "inspect", text] = process.argv.slice(2);
const chapter = "试验书/正文/第1章.md";
assert.match(
  vaultPath ?? "",
  /^content:\/\/com\.android\.externalstorage\.documents\/tree\/primary%3ALoreSAF-[a-zA-Z0-9-]+$/,
);
assert.ok(["inspect", "seed", "external", "short", "pause", "revoke"].includes(op));
if (op !== "inspect") {
  assert.match(vaultPath, /%3ALoreSAF-D4-/, "只能对本轮新建的独立测试目录注入故障或写样本");
}
if (op === "external") assert.ok(text, "请指定外部版本的测试正文");

const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", timeout: 10000 }).trim();
const pid = adb("shell", "pidof", pkg);
assert.match(pid, /^\d+$/);
const port = adb("forward", "tcp:0", "localabstract:webview_devtools_remote_" + pid);
const signal = AbortSignal.timeout(15000);
let socket;
try {
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list", { signal })).json();
  assert.equal(tabs.length, 1);
  const tab = tabs[0];
  assert.match(tab.url, /^https?:\/\/tauri\.localhost\//);
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, "open", { signal });
  let id = 0;
  async function evaluate(expression) {
    const message = {
      id: ++id,
      method: "Runtime.evaluate",
      params: { expression, awaitPromise: true, returnByValue: true },
    };
    socket.send(JSON.stringify(message));
    while (true) {
      const [event] = await once(socket, "message", { signal });
      const reply = JSON.parse(event.data);
      if (reply.id !== message.id) continue;
      assert.ok(!reply.error && !reply.result.exceptionDetails, event.data);
      return reply.result.result.value;
    }
  }
  assert.equal(
    await evaluate('localStorage.getItem("lore.vaultPath")'),
    vaultPath,
    "当前书库与指定测试树不一致",
  );
  async function invoke(command, args) {
    const result = await evaluate(
      "window.__TAURI_INTERNALS__.invoke(" +
        JSON.stringify(command) +
        "," +
        JSON.stringify(args) +
        ").catch(error=>({error}))",
    );
    assert.ok(!result?.error, JSON.stringify(result?.error));
    return result;
  }
  if (op !== "inspect") {
    console.log(await invoke("saf_probe", { op, vaultPath, relPath: chapter, text }));
  }
  if (op === "inspect" || op === "seed") {
    const tree = await invoke("scan_vault", { vaultPath });
    const book = tree.books.find((b) => b.relPath === "试验书");
    assert.equal(book?.name, "雨夜");
    assert.equal(book.chapters[0].relPath, chapter);
    assert.equal(book.volumes[0].chapters[0].relPath, "试验书/正文/第一卷/第2章.md");
    assert.ok(
      tree.directories.some(
        (d) => d.relPath === "资料" && d.documents.some((f) => f.relPath === "资料/笔记.md"),
      ),
    );
    assert.ok(tree.documents.some((f) => f.relPath === "随笔.md"));
    for (const relPath of [chapter, "试验书/正文/第一卷/第2章.md", "资料/笔记.md", "随笔.md"]) {
      const digest = await invoke("saf_probe", { op: "digest", vaultPath, relPath });
      if (digest.length > 65536) {
        console.log(relPath, digest.length, digest.hash);
        continue;
      }
      const file = await invoke("saf_probe", { op: "inspect", vaultPath, relPath });
      const bytes = Buffer.from(file.data, "base64");
      console.log(relPath, bytes.length, JSON.stringify(bytes.toString()), file.data);
    }
  }
} finally {
  socket?.close();
  adb("forward", "--remove", "tcp:" + port);
}
