import { it, expect } from "vitest";
import { A, B, setup, viewOf } from "./fixtures/editor";

it("书签随编辑映射并保留反向选区，导航不进入撤销历史", () => {
  const { parent, core } = setup();
  core.openDocument(A, "落雨。铜铃响");
  core.mount(parent);
  core.dispatch({ selection: { anchor: 5, head: 3 } });
  const point = core.captureLocation()!;
  core.revealRange(0);
  core.dispatch({ changes: { from: 0, insert: "昨日" } });
  core.openDocument(B, "乙");
  core.showDocument(B);
  core.showDocument(A);
  expect(core.restoreLocation(point)).toBe(true);
  expect(viewOf(parent).state.selection.main).toMatchObject({ anchor: 7, head: 5 });
  expect(core.changeHistory("undo")).toBe(true);
  expect(core.getText(A)).toBe("落雨。铜铃响");
  expect(core.changeHistory("undo")).toBe(false);
});
it("磁盘版本已变化时只接受唯一上下文", () => {
  const { parent, core } = setup();
  core.openDocument(A, "旧日");
  core.mount(parent);
  const point = core.captureLocation()!;
  core.setContent(A, "他问旧日");
  expect(core.restoreLocation(point)).toBe(true);
  expect(core.getSelection()?.from).toBe(4);
  core.setContent(A, "旧日，旧日。");
  expect(core.restoreLocation(point)).toBe(false);
  expect(core.revealRange(40)).toBe(false);
});
