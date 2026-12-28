import { expect, test } from "@playwright/test";
import { FIRST_VAULT } from "./fixtures/tauri-mock";
import {
  openNote,
  chapter,
  source,
  shortRows,
  chapterContent,
  editorButton,
  documentText,
  placeCaret,
} from "./fixtures/markdown";
import { externalDelete, mockState, UNDO_KEY, DOCUMENT_END_KEY, runtimeErrors } from "./helpers";

test("普通文档原位显示 Markdown、任务、表格和本地图片，阅读与源码往返不脏写", async ({ page }) => {
  const remote: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("images.example.org")) remote.push(r.url());
  });
  await openNote(page);
  const content = page.locator(".cm-content");
  await expect(page.locator(".cm-md-h1")).toHaveText("渡口随笔");
  await expect(page.locator(".cm-md-strong")).toHaveText("忽然");
  await expect(page.locator(".cm-md-em")).toHaveText("远处");
  await expect(page.locator(".cm-md-strike")).toHaveText("六点");
  await expect(page.locator(".cm-md-quote")).toHaveText("“今晚还走吗？”");
  await expect(page.locator(".cm-md-table-cell")).toHaveText([
    "章节",
    "地点",
    "状态",
    "一",
    "河岸",
    "已完成",
    "二",
    "",
    "待定",
  ]);
  await expect(page.locator(".cm-md-code-info")).toHaveText("ts");
  await expect(page.locator(".cm-md-image img")).toHaveAttribute("alt", "图");
  await expect(content).toContainText("外部");
  await expect(content).toContainText("<b>字面文字</b>");
  await expect(content.locator("b")).toHaveCount(0);
  await expect(page.locator(".cm-chapter-body")).toHaveCount(0);
  await expect(editorButton(page, "排版设置")).toHaveCount(0);
  await editorButton(page, "阅读").click();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(content).toHaveAttribute("aria-readonly", "true");
  await expect(content.locator(".cm-syntax-marker")).toHaveCount(0);
  await content.locator(".cm-md-task-box").last().click();
  await content.locator(".cm-md-h1").click();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("拦截写入");
  expect(await documentText(page)).toBe(source);
  await editorButton(page, "源码").click();
  await expect(content).toBeFocused();
  await expect(content.locator(".cm-line")).toHaveText(source.split("\n"));
  await expect(content.locator(".cm-lore-dialogue")).toHaveCount(0);
  await editorButton(page, "编辑").click();
  await expect(content.locator(".cm-lore-dialogue")).toHaveText("“今晚还走吗？”");
  await expect(page.locator(".cm-md-image img")).toBeVisible();
  expect(remote).toEqual([]);
  expect((await mockState(page)).saved).toEqual([]);
  expect(await runtimeErrors(page)).toEqual([]);
});

test("选区工具、快捷键和撤销保留 Markdown，普通文档与章节遵循各自的语法", async ({ page }) => {
  await openNote(page, false, "窗外有雨。\n");
  const tools = page.getByRole("group", { name: "选区格式" });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await expect(tools).toHaveCount(0);
  await placeCaret(page, 0, 2);
  await tools.getByRole("button", { name: "粗体" }).click();
  await expect(page.locator(".cm-md-strong")).toHaveText("窗外");
  expect(await documentText(page)).toBe("**窗外**有雨。\n");
  await page.keyboard.press(mod + "+i");
  expect(await documentText(page)).toBe("***窗外***有雨。\n");
  await page.keyboard.press(UNDO_KEY);
  expect(await documentText(page)).toBe("**窗外**有雨。\n");
  await page.keyboard.press(mod + "+b");
  expect(await documentText(page)).toBe("窗外有雨。\n");
  await editorButton(page, "阅读").click();
  await expect(tools).toHaveCount(0);
  await editorButton(page, "编辑").click();
  await editorButton(page, chapter.title).click();

  const start = chapterContent.indexOf("船快");
  await placeCaret(page, start, start + 2);
  await tools.getByRole("button", { name: "斜体" }).click();
  await expect(tools.getByRole("status")).toContainText("空格或标点");
  await placeCaret(page, start, start + 4);
  await tools.getByRole("button", { name: "粗体" }).click();
  await expect(tools.getByRole("status")).toHaveCount(0);
  await expect(page.locator(".cm-strong").last()).toHaveText("船快开了");
  await editorButton(page, "源码").click();
  await expect(page.locator(".cm-content")).toContainText("“**船快开了**。”");
  await expect(tools).toHaveCount(0);
  await page.keyboard.press(UNDO_KEY);
  await expect(page.locator(".cm-content")).toContainText("“船快开了。”");
});

test("聚焦库内链接时按键不改动原选区，回车打开文档", async ({ page }) => {
  const content = "[船期](时间表.md)\n\n- [ ] 不能误删的原稿";
  await openNote(page, false, content);
  await placeCaret(page, content.indexOf("不能"), content.indexOf("原稿"));
  const link = page.getByRole("link", { name: "船期" });
  await link.focus();
  await expect(link).toBeFocused();
  for (const key of [
    "Backspace",
    "Delete",
    process.platform === "darwin" ? "Meta+b" : "Control+b",
  ]) {
    await page.keyboard.press(key);
    expect(await documentText(page)).toBe(content);
  }
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  expect(await documentText(page)).toBe(content);
  expect((await mockState(page)).saved).toEqual([]);
});

test("表格空单元格在原始分隔符之间接受输入，图片和实体保留列宽", async ({ page }) => {
  const rows = [
    "| &amp; | ![灯](灯.png) | 三 |",
    "| 甲 |   | 丙 |",
    "| | 乙 | 丙 |",
    "| 甲 || 丙 |",
    "| 甲 | 乙 | |",
    "| | | |",
  ];
  const table = ["| A | B | C |", "| --- | --- | --- |", ...rows, "", ""].join("\n");
  await openNote(page, false, table);
  const widths = () =>
    page
      .locator(".cm-md-table")
      .evaluateAll((tableLines) =>
        tableLines.map((row) =>
          Array.from(row.querySelectorAll(".cm-md-table-cell"), (cell) =>
            Math.round(cell.getBoundingClientRect().width),
          ),
        ),
      );
  await expect(page.locator(".cm-md-table .cm-md-image img")).toBeVisible();
  const [head, ...body] = await widths();
  expect(head).toHaveLength(3);
  for (const row of body) expect(row).toEqual(head);
  for (const [index, column] of [
    [1, 1],
    [2, 0],
    [3, 1],
    [4, 2],
    [5, 2],
  ] as const) {
    await placeCaret(page, table.length);
    const row = page.locator(".cm-md-table").nth(index + 1);
    await row.locator(".cm-md-table-cell").nth(column).click();
    await expect(page.locator(".cm-md-table-source")).toHaveText(rows[index]!);
    await page.keyboard.insertText("新");
    const current = (await documentText(page)).split("\n")[index + 2]!;
    expect(current.split("|")[column + 1]?.trim()).toBe("新");
    expect(current.replace("新", "")).toBe(rows[index]);
    await page.keyboard.press(UNDO_KEY);
    expect(await documentText(page)).toBe(table);
  }
});

test("同一张插图只读取一次，外部删除后原位显示替代文字", async ({ page }) => {
  const doc = "![岸边](灯.png) ![江心](灯.png)\n\n![船尾](./灯.png)\n";
  await openNote(page, false, doc);
  const images = page.locator(".cm-md-image img");
  await expect(images).toHaveCount(3);
  await editorButton(page, "源码").click();
  await editorButton(page, "阅读").click();
  await expect(images).toHaveCount(3);
  const reads = async () =>
    (await mockState(page)).calls.filter((name) => name === "read_document_image").length;
  expect(await reads()).toBe(1);
  await externalDelete(page, FIRST_VAULT, "灯.png");
  await expect(images).toHaveCount(0);
  await expect(page.locator(".cm-md-image")).toHaveText(["▧ 岸边", "▧ 江心", "▧ 船尾"]);
  expect(await reads()).toBe(2);
  expect(await documentText(page)).toBe(doc);
});

test("表格内的文字和图片链接都可以打开文档，不会展开源码或改写表格", async ({ page }) => {
  const doc =
    "| 链接 | 图示 |\n|---|---|\n| [班次](时间表.md) | [![灯](灯.png)](时间表.md) |\n\n尾声";
  await openNote(page, false, doc);
  await page
    .getByRole("link", { name: "班次" })
    .click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  await page.getByRole("tab", { name: "随笔" }).click();
  await editorButton(page, "阅读").click();
  await page.locator(".cm-md-link .cm-md-image img").click();
  await expect(page.locator(".cm-md-h1")).toHaveText("航班");
  expect(await documentText(page)).toBe(doc);
  expect((await mockState(page)).saved).toEqual([]);
});

test("表格省略的空列只在首次输入时补齐，点击、移动和撤销保留原行", async ({ page }) => {
  await openNote(page, false, shortRows);
  for (const [row, column, expected] of [
    [1, 1, "甲|新"],
    [1, 2, "甲||新"],
    [2, 2, "| 甲 ||新"],
    [3, 2, "甲|乙|新"],
    [4, 2, "甲|乙\\ |新"],
  ] as const) {
    await placeCaret(page, shortRows.length);
    await page.locator(".cm-md-table").nth(row).locator(".cm-md-table-cell").nth(column).click();
    expect(await documentText(page)).toBe(shortRows);
    await page.keyboard.insertText("新");
    expect((await documentText(page)).split("\n")[row + 1]).toBe(expected);
    await page.keyboard.press(UNDO_KEY);
    expect(await documentText(page)).toBe(shortRows);
  }
  await placeCaret(page, shortRows.length);
  await page.locator(".cm-md-table").nth(1).locator(".cm-md-table-cell").last().click();
  await page.keyboard.press("Backspace");
  expect(await documentText(page)).toBe(shortRows);
});

test("折叠嵌套标记时，中文引号与句号不落单，原文和链接保持完整", async ({ page }) => {
  const prefix = "这是正文内容之一。猫轻轻地走过。";
  const doc =
    [
      "“***词语***”，正文。",
      "“**[词语](时间表.md)**”，正文。",
      "《**词语**》正文。",
      "*词语*。正文。",
    ]
      .map((s) => prefix + s)
      .join("\n") + "\n\n末段。";
  await openNote(page, false, doc);
  const measure = () =>
    page
      .locator(".cm-line")
      .filter({ hasText: prefix })
      .evaluateAll((elements) => {
        let breaks = 0;
        const split: string[] = [];
        for (const el of elements) {
          const line = el as HTMLElement;
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          const chars: { char: string; range: Range }[] = [];
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            for (let i = 0; i < node.length; i++) {
              const range = new Range();
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              chars.push({ char: node.data.charAt(i), range });
            }
          }
          for (let width = 225; width < 435; width += 7) {
            line.style.width = width + "px";
            let prev = "",
              top = 0;
            for (const { char, range } of chars) {
              const y = range.getBoundingClientRect().top;
              if (prev && y > top + 10) {
                breaks++;
                if (/[“《]/.test(prev) || /[。”》，]/.test(char)) split.push(prev + char);
              }
              prev = char;
              top = y;
            }
          }
          line.style.removeProperty("width");
        }
        return { breaks, split };
      });
  for (const kind of ["document", "chapter"]) {
    if (kind === "chapter") {
      await editorButton(page, chapter.title).click();
      await editorButton(page, "编辑").click();
      await page.keyboard.press(DOCUMENT_END_KEY);
      await page.keyboard.insertText(
        doc
          .split("\n")
          .filter((s) => !s.includes("[词语]"))
          .join("\n"),
      );
    }
    for (const presentation of ["编辑", "阅读"]) {
      if (presentation === "阅读") await editorButton(page, presentation).click();
      const result = await measure();
      expect(result.breaks).toBeGreaterThan(20);
      expect(result.split).toEqual([]);
      if (kind === "document")
        await expect(page.getByRole("link", { name: "词语" })).toHaveCount(1);
    }
  }
  expect(await documentText(page)).toBe(doc);
  expect(await runtimeErrors(page)).toEqual([]);
});

test("长文正文连续输入不重挂文末引用的插图，改变语法结构会重新核对定义", async ({ page }) => {
  const doc =
    "![江心][图] [船次][表]\n\n桥头。\n\n" +
    "普通内容。\n\n".repeat(22000) +
    "\n[图]: 灯.png\n[表]: 时间表.md\n";
  await openNote(page, false, doc);
  await placeCaret(page, doc.indexOf("桥头") + 1);
  const img = page.locator(".cm-md-image img");
  await expect(img).toBeVisible();
  const original = await img.elementHandle();
  for (const word of ["东", "边", "的木"]) {
    await page.keyboard.insertText(word);
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await expect(page.getByRole("link", { name: "船次" })).toHaveAttribute(
      "data-lore-path",
      "时间表.md",
    );
  }
  await placeCaret(page, doc.indexOf("桥头"));
  await page.keyboard.insertText("~~~\n");
  await expect(img).toHaveCount(0);
  await expect(page.getByRole("link", { name: "船次" })).toHaveCount(0);
  await page.keyboard.press(UNDO_KEY);
  await expect(img).toBeVisible();
  expect(await documentText(page)).toBe(doc.replace("桥头", "桥东边的木头"));
});

test("长文开头可解析文末的引用定义，全选复制覆盖未渲染的段落", async ({ page }) => {
  const doc = "[首链接][xx]\n\n" + "普通内容。\n\n".repeat(20000) + "\n[xx]: 时间表.md\n";
  await openNote(page, false, doc);
  await editorButton(page, "阅读").click();
  await expect(page.getByRole("link", { name: "首链接" })).toHaveAttribute(
    "data-lore-path",
    "时间表.md",
  );
  await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
  const copied = await page.locator(".cm-content").evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }),
    );
    return data.getData("text/plain");
  });
  expect(copied.length).toBe(doc.length);
  expect(copied).toBe(doc);
  expect((await mockState(page)).saved).toEqual([]);
  await editorButton(page, "编辑").click();
  await placeCaret(page, 0);
  await page.evaluate((from) => {
    const core = window.__loreWorkbench.runtime.editorCore;
    for (const name of ["临时页.md", "已更正.md"]) {
      core.dispatch({ changes: { from, to: from + "时间表.md".length, insert: name } });
    }
  }, doc.indexOf("时间表.md"));
  await editorButton(page, "阅读").click();
  await expect(page.getByRole("link", { name: "首链接" })).toHaveAttribute(
    "data-lore-path",
    "已更正.md",
  );
  expect(await documentText(page)).toBe(doc.replace("时间表.md", "已更正.md"));
});
