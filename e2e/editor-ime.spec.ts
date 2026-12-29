import { expect, test, type Page, type CDPSession } from "@playwright/test";
import {
  editNote,
  source,
  shortRows,
  editorButton,
  documentText,
  placeCaret,
  androidEditor,
} from "./fixtures/markdown";
import { mockState, UNDO_KEY, REDO_KEY, runtimeErrors } from "./helpers";

function preedit(cdp: CDPSession, text: string) {
  return cdp.send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
}

// Trigger a transition in the same event that confirms the candidate, before
// the next frame or a Playwright round trip can hide a lost last change.
async function transitionOnCommit(page: Page, transition: "remount" | "read") {
  await page.locator(".cm-content").evaluate((el, action) => {
    const core = window.__loreWorkbench.runtime.editorCore;
    const parent = el.closest<HTMLElement>(".lore-editor-mount")!;
    const context = (el as HTMLElement & { editContext?: EventTarget }).editContext;
    if (action === "read" && !context) throw new Error("EditContext not attached");
    (context ?? el).addEventListener(
      "compositionend",
      () => {
        if (action === "read") {
          core.setPresentation("reading");
          core.setPresentation("formatted");
        } else {
          core.unmount();
          core.mount(parent);
        }
        core.focus();
        parent.dataset.transition = action;
      },
      { once: true },
    );
  }, transition);
}

async function commitAndSwitch(page: Page, transition: "remount" | "read") {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await editNote(page, transition === "read", shortRows);
  await page.locator(".cm-md-table").nth(1).locator(".cm-md-table-cell").last().click();
  const cdp = await page.context().newCDPSession(page);
  await preedit(cdp, "xin");
  await transitionOnCommit(page, transition);
  await cdp.send("Input.insertText", { text: "新" });
  await cdp.detach();
  await expect(page.locator(".lore-editor-mount")).toHaveAttribute("data-transition", transition);
  const filled = shortRows.replace("甲", "甲||新");
  await expect.poll(() => documentText(page)).toBe(filled);
  await expect
    .poll(async () => (await mockState(page)).saved.map((item) => item.content), { timeout: 6000 })
    .toEqual([filled]);
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe(shortRows);
  expect(await runtimeErrors(page)).toEqual([]);
  expect(errors).toEqual([]);
}

test("缺列选词确认后同步重挂，桌面 DOM 仍保存完整原行并可撤销", ({ page }) =>
  commitAndSwitch(page, "remount"));
test("桌面打开源码不会把预编辑拼音写入正文", async ({ page }) => {
  const original = "## 清晨\n\n雨停了。";
  await editNote(page, false, original);
  const cdp = await page.context().newCDPSession(page);
  await preedit(cdp, "xia");
  await expect(page.locator(".cm-content")).toContainText("xia");
  await editorButton(page, "查看 Markdown 源码").click();
  await expect(page.locator(".cm-content")).not.toContainText("xia");
  expect(await documentText(page)).toBe(original);
  await editorButton(page, "返回正文").click();
  await expect(page.locator(".cm-content")).toBeFocused();
  await cdp.send("Input.insertText", { text: "夏" });
  await cdp.detach();
  await expect
    .poll(async () => (await mockState(page)).saved.map((item) => item.content), { timeout: 6000 })
    .toEqual([original + "夏"]);
});

test("任务勾选、选区、表格和代码块里的中文组字保留原始 Markdown 与撤销历史", async ({ page }) => {
  await editNote(page);
  const check = page.locator(".cm-md-task-box").last();
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => documentText(page)).toBe(source.replace("[ ]", "[x]"));
  await editorButton(page, "查看 Markdown 源码").click();
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe(source);
  await editorButton(page, "返回正文").click();
  const cdp = await page.context().newCDPSession(page);
  let expected = source;
  for (const [target, input, committed] of [
    ["河岸", "dong", "东"],
    ["夜色", "shen", "深"],
    ["忽然", "you", "又"],
  ] as const) {
    const pos = expected.indexOf(target) + 1;
    await placeCaret(page, pos);
    if (target === "河岸")
      await expect(page.locator(".cm-md-table-source")).toContainText("| 一 | 河岸");
    await preedit(cdp, input);
    await expect(page.locator(".cm-content")).toContainText(input);
    expect(await documentText(page)).toBe(expected);
    await cdp.send("Input.insertText", { text: committed });
    expected = expected.slice(0, pos) + committed + expected.slice(pos);
    await expect.poll(() => documentText(page)).toBe(expected);
  }
  await cdp.detach();
  await expect(page.locator(".cm-md-strong")).toHaveText("忽又然");
  await expect(page.locator(".cm-md-table-cell").nth(4)).toHaveText("河东岸");
  await expect
    .poll(async () => (await mockState(page)).saved.at(-1)?.content, { timeout: 6000 })
    .toBe(expected);
  await page.keyboard.press(UNDO_KEY);
  await expect.poll(() => documentText(page)).toBe(expected.replace("忽又然", "忽然"));
  await page.keyboard.insertText("仍");
  await expect.poll(() => documentText(page)).toBe(expected.replace("忽又然", "忽仍然"));
});

async function composeInCell(page: Page, mobile: boolean) {
  await editNote(page, mobile, shortRows);
  const last = page.locator(".cm-md-table").nth(1).locator(".cm-md-table-cell").last();
  if (mobile) await last.tap();
  else await last.click();
  const cdp = await page.context().newCDPSession(page);
  for (const text of ["x", "", "x", "xi", "xia", "", "xia", "xi", "xin"]) {
    await preedit(cdp, text);
    if (text === "xi") {
      // A Mod can reload at any point in the composition.
      await page.evaluate(() => window.__loreWorkbench.runtime.editorCore.setExtensions([]));
    }
    await expect(page.locator(".cm-md-table-source")).toHaveText("甲||" + text);
    expect(await documentText(page)).toBe(shortRows);
  }
  await cdp.send("Input.insertText", { text: "新" });
  await cdp.detach();
  const filled = shortRows.replace("甲", "甲||新");
  await expect.poll(() => documentText(page)).toBe(filled);
  await page.keyboard.press(UNDO_KEY);
  await expect.poll(() => documentText(page)).toBe(shortRows);
  await page.keyboard.press(REDO_KEY);
  expect(await documentText(page)).toBe(filled);
  await page.keyboard.press(UNDO_KEY);
  await expect(page.locator(".cm-md-table-source")).toHaveText("甲||");
  // No second click. The next candidate belongs to the same virtual column.
  await page.keyboard.insertText("夏");
  expect(await documentText(page)).toBe(shortRows.replace("甲", "甲||夏"));
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe(shortRows);
  expect(await runtimeErrors(page)).toEqual([]);
}
test("表格缺列时，取消拼音不写入，确认后整格一起撤销", ({ page }) => composeInCell(page, false));

async function editSelectedParagraphs(page: Page, mobile: boolean) {
  await editNote(page, mobile, "船。\n河。");
  await page.keyboard.insertText("来");
  const initial = "船。\n河。来";
  const cdp = await page.context().newCDPSession(page);
  const saved = async () => (await mockState(page)).saved.map((item) => item.content);
  await placeCaret(page, 4, 1);
  const bold = editorButton(page, "粗体");
  await expect(bold).toBeEnabled();
  // The DOM path removes the multi-line selection before showing preedit.
  // EditContext may report Backspace as an ordinary deletion mid-candidate.
  for (const text of ["xia", "xi", "xin"]) {
    await preedit(cdp, text);
    await expect(page.locator(".cm-content")).toContainText(text);
    await expect(bold).toBeDisabled();
    expect(await documentText(page)).toBe(initial);
  }
  await page.locator(".cm-content").evaluate((content) => {
    for (const inputType of ["historyUndo", "historyRedo"]) {
      content.dispatchEvent(
        new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
      );
    }
  });
  await expect.poll(saved, { timeout: 6000 }).toEqual([initial]);
  await expect(page.locator(".cm-content")).toContainText("xin");
  await preedit(cdp, "");
  await expect(bold).toBeEnabled();
  expect(await documentText(page)).toBe(initial);
  // Cancelling restores the original selection. Type over it without reselecting.
  for (const text of ["lan", "la", "lai"]) await preedit(cdp, text);
  await cdp.send("Input.insertText", { text: "来" });
  await cdp.detach();
  await expect.poll(() => documentText(page)).toBe("船来。来");
  await expect.poll(saved, { timeout: 6000 }).toEqual([initial, "船来。来"]);
  for (let pass = 0; pass < 2; pass++) {
    if (mobile) await editorButton(page, "撤销").tap();
    else await page.keyboard.press(UNDO_KEY);
    expect(await documentText(page)).toBe(initial);
    await expect(bold).toBeEnabled();
    if (mobile) await editorButton(page, "重做").tap();
    else await page.keyboard.press(REDO_KEY);
    expect(await documentText(page)).toBe("船来。来");
    await expect(bold).toHaveCount(0);
  }
  await page.keyboard.insertText("了");
  expect(await documentText(page)).toBe("船来了。来");
  expect(await runtimeErrors(page)).toEqual([]);
}

test("跨段选词、退格和取消保留原选区与原稿，确认后只保存一次", ({ page }) =>
  editSelectedParagraphs(page, false));

async function cancelCompositionWithRedo(page: Page, mobile: boolean) {
  await editNote(page, mobile, "船");
  await page.keyboard.insertText("回来");
  await page.keyboard.insertText("了");
  await page.keyboard.insertText("。");
  const history = (redo = false) =>
    mobile
      ? editorButton(page, redo ? "重做" : "撤销").tap()
      : page.keyboard.press(redo ? REDO_KEY : UNDO_KEY);
  await history();
  expect(await documentText(page)).toBe("船回来了");
  const cdp = await page.context().newCDPSession(page);
  for (const text of ["x", "xia", "", "le", ""]) {
    await preedit(cdp, text);
    await expect(page.locator(".cm-content")).toHaveText("船回来了" + text);
  }
  await cdp.detach();
  await page.evaluate(() => window.__loreWorkbench.runtime.editorCore.whenCompositionSettled());
  await history(true);
  expect(await documentText(page)).toBe("船回来了。");
  for (const text of ["船回来了", "船回来", "船"]) {
    await history();
    expect(await documentText(page)).toBe(text);
  }
  expect(await runtimeErrors(page)).toEqual([]);
}

test("浏览器连续取消两次拼音后保留重做，撤销不经过空步骤", ({ page }) =>
  cancelCompositionWithRedo(page, false));

test("替换选区后反复撤销和重做，继续打字不会覆盖已提交的字", async ({ page }) => {
  await editNote(page, false, "春雨。\n晨雾。");
  await placeCaret(page, 0, 2);
  await page.keyboard.insertText("新");
  for (let pass = 0; pass < 2; pass++) {
    await page.keyboard.press(UNDO_KEY);
    await expect(editorButton(page, "粗体")).toBeVisible();
    await page.keyboard.press(REDO_KEY);
    await expect(editorButton(page, "粗体")).toHaveCount(0);
  }
  await page.keyboard.insertText("春");
  expect(await documentText(page)).toBe("新春。\n晨雾。");
});

test("漏发组字结束事件后，下一次正常输入仍可保存和撤销", async ({ page }) => {
  await editNote(page, false, "船");
  await page.locator(".cm-content").evaluate((content) => {
    content.dispatchEvent(new CompositionEvent("compositionstart", { data: "´", bubbles: true }));
  });
  await page.keyboard.insertText("é");
  await page.keyboard.insertText("好");
  await expect.poll(() => documentText(page)).toBe("船é好");
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe("船é");
});

test.describe("Android DOM 输入", () => {
  // Exercise CM's older Android path in current Chromium without EditContext.
  test.use(androidEditor(119));
  test("取消单字母拼音后保留选区，确认后立即重挂仍保存末次选词", async ({ page }) => {
    await editNote(page, true, "船。\n河。");
    const cdp = await page.context().newCDPSession(page);
    const content = page.locator(".cm-content");
    await placeCaret(page, 0, 1);
    await preedit(cdp, "x");
    await expect(content).toContainText("x");
    await preedit(cdp, "");
    await expect(editorButton(page, "粗体")).toBeEnabled();
    expect(await documentText(page)).toBe("船。\n河。");
    await preedit(cdp, "xin");
    await transitionOnCommit(page, "remount");
    await cdp.send("Input.insertText", { text: "新" });
    await cdp.detach();
    await expect.poll(() => documentText(page)).toBe("新。\n河。");
    await expect
      .poll(async () => (await mockState(page)).saved.map((item) => item.content), {
        timeout: 6000,
      })
      .toEqual(["新。\n河。"]);
    await editorButton(page, "撤销").tap();
    expect(await documentText(page)).toBe("船。\n河。");
    expect(await runtimeErrors(page)).toEqual([]);
  });
  test("旧输入路径取消和确认缺列表格的中文组字", ({ page }) => composeInCell(page, true));
  test("旧输入路径连续取消两次拼音后保留重做", ({ page }) => cancelCompositionWithRedo(page, true));
});

async function dragSelection(page: Page) {
  const prefix = "# 校对样稿\n\n开头。\n";
  const selected = "你好。".repeat(150);
  const tail = "新，。！？：“”‘’（）abc你好";
  const original = prefix + selected + tail;
  await editNote(page, true, original);
  const end = prefix.length + selected.length;
  await placeCaret(page, end);
  // Move just one endpoint in the DOM as Android's selection handles do.
  // A core.dispatch selection would bypass CM's touch drag heuristic.
  await page
    .locator(".cm-line")
    .last()
    .evaluate(async (line, length) => {
      const text = line.firstChild!;
      getSelection()!.setBaseAndExtent(text, length, text, 0);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    }, selected.length);
  const selection = () =>
    page.evaluate(() => {
      const point = window.__loreWorkbench.runtime.editorCore.captureLocation();
      return [point?.anchor, point?.head];
    });
  expect(await selection()).toEqual([end, prefix.length]);
  return { original, prefix, tail, end, selection };
}

test.describe("移动端文档", () => {
  test.use(androidEditor());
  test("手机在组字中锁定正文，取消未确认的拼音并保留撤销记录", async ({ page }) => {
    await editNote(page, true, "渡口");
    await page.keyboard.insertText("夜");
    const cdp = await page.context().newCDPSession(page);
    await preedit(cdp, "xia");
    await expect(page.locator(".cm-content")).toContainText("xia");
    await editorButton(page, "切换到阅读模式").tap();
    await expect(page.getByLabel("阅读模式", { exact: true })).toHaveText("渡口夜");
    await cdp.detach();
    expect(await documentText(page)).toBe("渡口夜");
    await editorButton(page, "切换到编辑模式").tap();
    await editorButton(page, "撤销").tap();
    expect(await documentText(page)).toBe("渡口");
    expect(await runtimeErrors(page)).toEqual([]);
  });

  test("EditContext 拖动选区后立即查找，正文选区与命中同步，返回恢复反向选区", async ({ page }) => {
    const { original, prefix, end, selection } = await dragSelection(page);
    const result = await page.evaluate(() => {
      const core = window.__loreWorkbench.runtime.editorCore;
      const point = core.captureLocation()!;
      core.find.start("开头", false);
      const hit = getSelection()!.toString();
      core.find.clear();
      const restored = core.restoreLocation(point);
      return { hit, restored, text: getSelection()!.toString() };
    });
    expect(result).toEqual({
      hit: "开头",
      restored: true,
      text: original.slice(prefix.length, end),
    });
    expect(await selection()).toEqual([end, prefix.length]);
    expect(await documentText(page)).toBe(original);
    expect(await runtimeErrors(page)).toEqual([]);
  });

  test("EditContext 拖动选区后立即选词，换行重排和滚动不会把后续标点移到词首", async ({ page }) => {
    const { original, prefix, tail, end, selection } = await dragSelection(page);
    await page.keyboard.insertText("你们");
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    expect(await selection()).toEqual([prefix.length + 2, prefix.length + 2]);
    await page.keyboard.insertText("。");
    expect(await documentText(page)).toBe(prefix + "你们。" + tail);
    await editorButton(page, "撤销").tap();
    await editorButton(page, "撤销").tap();
    expect(await documentText(page)).toBe(original);
    expect(await selection()).toEqual([end, prefix.length]);
    await editorButton(page, "重做").tap();
    expect(await documentText(page)).toBe(prefix + "你们" + tail);
    expect(await selection()).toEqual([prefix.length + 2, prefix.length + 2]);
    expect(await runtimeErrors(page)).toEqual([]);
  });

  test("EditContext 用相同开头的短词替换长选区后，文末仍可定位和输入", async ({ page }) => {
    const prefix = "# 校对样稿\n\n开头。\n";
    const selection = "你好。".repeat(100);
    const tail = "新，。！？：“”‘’（）abc你好";
    const original = prefix + selection + tail;
    const after = prefix + "你好" + tail;
    await editNote(page, true, original);
    const contextText = () =>
      page
        .locator(".cm-content")
        .evaluate(
          (el) => (el as HTMLElement & { editContext?: { text: string } }).editContext?.text,
        );
    await placeCaret(page, prefix.length, prefix.length + selection.length);
    await page.keyboard.insertText("你好");
    expect(await documentText(page)).toBe(after);
    expect(await contextText()).toBe(after);
    await page.keyboard.insertText("。");
    const sentence = prefix + "你好。" + tail;
    expect(await documentText(page)).toBe(sentence);
    await placeCaret(page, sentence.length);
    await page.keyboard.insertText("末");
    expect(await documentText(page)).toBe(sentence + "末");
    expect(await contextText()).toBe(sentence + "末");
    for (const expected of [sentence, after, original]) {
      await editorButton(page, "撤销").tap();
      expect(await documentText(page)).toBe(expected);
      expect(await contextText()).toBe(expected);
    }
    expect(
      await page.evaluate(() => window.__loreWorkbench.runtime.editorCore.getSelection()),
    ).toMatchObject({ from: prefix.length, to: prefix.length + selection.length });
    await editorButton(page, "重做").tap();
    expect(await documentText(page)).toBe(after);
    expect(await contextText()).toBe(after);
    expect(await runtimeErrors(page)).toEqual([]);
  });

  test("EditContext 跨段选词、退格和取消保留原选区与原稿，确认后只保存一次", ({ page }) =>
    editSelectedParagraphs(page, true));

  test("EditContext 连续取消两次拼音后保留重做，撤销不经过空步骤", ({ page }) =>
    cancelCompositionWithRedo(page, true));

  test("手机顶栏只撤销已提交的文字，组字时点撤销不会中断输入", async ({ page }) => {
    await editNote(page, true, "船");
    await page.keyboard.insertText("来");
    const undo = editorButton(page, "撤销");
    const cdp = await page.context().newCDPSession(page);
    await preedit(cdp, "le");
    await expect(page.locator(".cm-content")).toHaveText("船来le");
    await expect(undo).toBeDisabled();
    await undo.tap({ force: true });
    await expect(page.locator(".cm-content")).toHaveText("船来le");
    expect(await documentText(page)).toBe("船来");
    await cdp.send("Input.insertText", { text: "了" });
    await cdp.detach();
    await expect.poll(() => documentText(page)).toBe("船来了");
    await undo.tap();
    expect(await documentText(page)).toBe("船来");
    await editorButton(page, "重做").tap();
    expect(await documentText(page)).toBe("船来了");
  });
  test("触屏表格缺列时取消和确认中文组字", ({ page }) => composeInCell(page, true));
  test("EditContext 选词结束同步切换阅读并返回，保留整行且无嵌套更新", ({ page }) =>
    commitAndSwitch(page, "read"));
});
