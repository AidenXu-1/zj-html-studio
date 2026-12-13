import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import type HtmlStudioPlugin from "../src/main";
import { CourseRail } from "../src/presentation/course-rail";
import type { LectureContext } from "../src/presentation/presenter";

vi.mock("obsidian", () => ({
  Component: class { register() {} registerEvent() {} },
  setIcon: vi.fn(), TFile: class {}
}));
vi.mock("../src/view/page-menu", () => ({ PageMenu: class { close() {} } }));
vi.mock("../src/presentation/course-script", () => ({
  CourseScript: class { original = false; name = "讲稿"; remark = ""; status = ""; update() {} }
}));
const edits = vi.hoisted(() => ({ setText: vi.fn(), create: vi.fn<(...args: unknown[]) => void>() }));
vi.mock("../src/presentation/lecture-editor", () => ({
  LectureEditor: class {
    constructor(...args: unknown[]) { edits.create(...args); }
    setText = edits.setText;
    setPath() {}
    getFormatState() { return null; }
    destroy() {}
  }
}));

function fixture() {
  edits.create.mockClear();
  edits.setText.mockClear();
  const panel = { inert: false };
  const node = (): object => ({
    parentElement: panel, dataset: {}, style: { setProperty() {} },
    createDiv: node, createSpan: node, createEl: node,
    addClass() {}, setText() {}, setAttribute() {}, addEventListener() {}, empty() {}
  });
  let notify!: () => void;
  let modified!: (file: { path: string }) => void;
  const note = { path: "notes.md" };
  const draft = { note, text: "开场", error: "" };
  const open = vi.fn(async (_context: LectureContext) => draft);
  const plugin = {
    settings: { lectureNotes: { "lesson.html": note.path } },
    app: { vault: {
      getAbstractFileByPath: () => note,
      on: (_: string, callback: typeof modified) => { modified = callback; }
    } },
    presenter: {
      notes: { open, change: (_: unknown, text: string) => { draft.text = text; notify(); } },
      subscribe: (callback: () => void) => { notify = callback; }
    }
  } as unknown as HtmlStudioPlugin;
  const rail = new CourseRail(node() as HTMLElement, plugin, Object.assign(new TFile(), { path: "lesson.html" }), vi.fn(), vi.fn());
  rail.onload();
  const titles = Array.from({ length: 148 }, (_, index) => "标题" + index);
  const pages = titles.map(title => ({ title }));
  const move = (current: number) => rail.update({ deck: { current, pages } }, titles, false);
  return { move, panel, notify, modified, draft, open };
}

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

describe("lecture rail refresh", () => {
  it("leaves folded pages unrendered, reopening only the current slide", async () => {
    const { panel, open, move, notify } = fixture();
    move(1);
    await flush();
    panel.inert = true;
    for (let i = 1; i <= 148; i++) { move(i); notify(); await flush(); }
    expect(open).toHaveBeenCalledTimes(1);
    panel.inert = false;
    move(148);
    await flush();
    expect(open.mock.calls.map(([context]) => context.deck.current)).toEqual([1, 148]);
    expect(edits.create.mock.calls.map(args => args[5])).toEqual([1, 148]);
  });

  it("ignores unrelated signals and typing echoes but picks up disk and second-window edits", async () => {
    const { move, open, draft, notify, modified } = fixture();
    move(1);
    await flush();
    const type = edits.create.mock.calls[0]![6] as (text: string) => void;
    for (const text of ["今", "今天", "今天好"]) { type(text); notify(); await flush(); }
    modified({ path: "unrelated.md" });
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
    expect(edits.setText).not.toHaveBeenCalled();
    modified(draft.note);
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
    draft.text = "另一窗口";
    notify();
    await flush();
    expect(edits.setText.mock.calls).toEqual([["另一窗口"]]);
    expect(edits.create).toHaveBeenCalledTimes(1);
  });
});
