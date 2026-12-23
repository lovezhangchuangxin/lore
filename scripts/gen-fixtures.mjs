#!/usr/bin/env node
// Generate deterministic local vaults used for manual runs and performance
// budgets (docs/design/performance-budgets.md). Output goes to tmp/fixtures.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "tmp", "fixtures");

// --- deterministic pseudo-random text ---------------------------------------
let seed = 0x9e3779b9;
function nextRandom() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
}

const SENTENCE_PARTS = [
  "夜色压在山脊上",
  "风从旧城墙的缺口里穿过来",
  "他把灯芯拨亮了一些",
  "远处传来更夫的梆子声",
  "石阶上落着一层薄薄的霜",
  "有人在小巷尽头低声说话",
  "雨水顺着瓦檐滴进陶罐",
  "她停下来听了一会儿",
  "纸页在指间发出轻响",
  "天边浮起一线灰白",
  "炉子里的炭火还没熄",
  "门外的马蹄声渐渐远了",
  "众人谁也没有先开口",
  "他把那封信重新折好",
  "灯影在墙上轻轻晃动",
  "街市还未醒来",
];
const SENTENCE_TAILS = [
  "。",
  "。",
  "。",
  "，像是在等什么人。",
  "，却什么也没有说。",
  "，一切又归于安静。",
];

function sentence() {
  const part = SENTENCE_PARTS[Math.floor(nextRandom() * SENTENCE_PARTS.length)];
  const tail = SENTENCE_TAILS[Math.floor(nextRandom() * SENTENCE_TAILS.length)];
  return part + tail;
}

function paragraph(targetLength) {
  let text = "";
  while (text.length < targetLength) {
    text += sentence();
  }
  return text;
}

/** Plain body text of at least `charCount` characters (no title). */
function body(charCount) {
  const blocks = [];
  let total = 0;
  let index = 0;
  while (total < charCount) {
    const remaining = charCount - total;
    if (remaining < 80) {
      blocks.push(sentence());
      total += blocks[blocks.length - 1].length;
      break;
    }
    let block = paragraph(Math.min(140, Math.max(40, remaining)));
    // Sprinkle supported chapter syntax in about every 8th paragraph.
    if (index % 8 === 3) {
      block = `${block.slice(0, 12)}，**${block.slice(12, 16)}**，${block.slice(16)}`;
    } else if (index % 8 === 6) {
      block = `${block.slice(0, 10)}，*${block.slice(10, 14)}*，${block.slice(14)}`;
    }
    blocks.push(block);
    total += block.length;
    index += 1;
  }
  return blocks.join("\n\n");
}

function chapterFile(title, charCount) {
  return `# ${title}\n\n${body(charCount)}\n`;
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function createBook(vaultDir, bookName) {
  const bookDir = path.join(vaultDir, bookName);
  fs.mkdirSync(path.join(bookDir, ".lore"), { recursive: true });
  writeFile(
    path.join(bookDir, ".lore", "book.json"),
    `${JSON.stringify({ version: 1, title: bookName })}\n`,
  );
  fs.mkdirSync(path.join(bookDir, "正文"), { recursive: true });
  return bookDir;
}

function padChapter(n) {
  return `第${n}章`;
}

// --- 1. dev vault: small, for opening and editing manually -------------------
function buildDevVault() {
  const vault = path.join(fixturesDir, "dev-vault");
  const book = createBook(vault, "示例书");

  for (const [n, title, extra] of [
    [1, "初入", ""],
    [2, "夜雨", ""],
    [3, "旧信", ""],
  ]) {
    const text = `# ${padChapter(n)} ${title}\n\n${paragraph(120)}\n\n**重要** 的段落在这里，*强调* 也支持。\n\n3*4*5 不是斜体。\n${extra}`;
    writeFile(path.join(book, "正文", `${padChapter(n)} ${title}.md`), text);
  }
  writeFile(
    path.join(book, "正文", "第一卷 起势", "第4章 风起.md"),
    `# 第4章 风起\n\n${paragraph(160)}\n`,
  );
  writeFile(path.join(book, "大纲.md"), "# 大纲\n\n- 第一卷：起势\n- 第二卷：风云\n");
  return vault;
}

// --- 2. performance vault: fixed datasets ①–④ --------------------------------
function buildPerfVault() {
  const vault = path.join(fixturesDir, "perf-vault");

  // ① 2万字单章 + ② 5万字单章
  const longBook = createBook(vault, "长章测试");
  writeFile(path.join(longBook, "正文", "两万字.md"), chapterFile("两万字", 20000));
  writeFile(path.join(longBook, "正文", "五万字.md"), chapterFile("五万字", 50000));

  // ③ 500 章 / 150 万字（每章约 3000 字，10 卷 × 50 章）
  const longNovel = createBook(vault, "长篇五百章");
  for (let volume = 1; volume <= 10; volume += 1) {
    const volumeName = `第${volume}卷 卷${volume}`;
    for (let i = 1; i <= 50; i += 1) {
      const chapterNo = (volume - 1) * 50 + i;
      const title = `${padChapter(chapterNo)} 故事${chapterNo}`;
      writeFile(path.join(longNovel, "正文", volumeName, `${title}.md`), chapterFile(title, 3000));
    }
  }

  // ④ 2000 章目录
  const bigToc = createBook(vault, "两千章目录");
  for (let i = 1; i <= 2000; i += 1) {
    const title = `${padChapter(i)} 第${i}个故事`;
    writeFile(path.join(bigToc, "正文", `${title}.md`), `# ${title}\n\n${paragraph(120)}\n`);
  }
  return vault;
}

const devVault = buildDevVault();
const perfVault = buildPerfVault();
console.log(`fixtures ready:\n  dev vault:  ${devVault}\n  perf vault: ${perfVault}`);
