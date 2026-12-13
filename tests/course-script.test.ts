import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import type HtmlStudioPlugin from "../src/main";
import { CourseScript, registerCourseScripts } from "../src/presentation/course-script";
import { ScriptStore } from "../src/presentation/course-script-store";
import { affectedPages, paragraphs, remap, ScriptDocument, suggestScriptMapping, validMapping } from "../src/presentation/course-script-map";

vi.mock("obsidian", () => ({
  TFile: class {}, TFolder: class {}, Modal: class {}, FuzzySuggestModal: class {}, Notice: class {}
}));

const titles = ["起点", "节拍", "结束"];
const sample = "\uFEFF---\r\nfoo: 第 1 页\r\n---\r\n# 演讲\r\n\r\n"
  + "## 第 1 页 · 起点\r\n\r\n一\r\n二\r\n\r\n## 第 2 页\r\n三\r\n## 第 3 页\r\n四\r\n";

describe("manuscript alignment", () => {
  it("preserves metadata, headings, blank lines and CRLF while shifting later pages", () => {
    const before = suggestScriptMapping(paragraphs(sample, titles), 3);
    const doc = new ScriptDocument(sample, before);
    expect(doc.text(1)).toBe("一\n二");
    doc.change(1, "**长一点**\n另外一行\n最后一行");
    doc.change(3, "另一页");
    doc.change(2, "仍然是第二页");
    expect(doc.raw).toBe(sample.replace("一\r\n二", "**长一点**\r\n另外一行\r\n最后一行").replace("三", "仍然是第二页").replace("四", "另一页"));
    expect(doc.text(2)).toBe("仍然是第二页");
    expect(validMapping(doc.mapping, doc.raw, 3)).toBe(true);
    expect(new ScriptDocument(doc.raw, doc.mapping).text(3)).toBe("另一页");
    expect(before.starts[2]).toBe(sample.indexOf("## 第 3 页"));
  });
  it("keeps speaker text after inline page markers available for editing", () => {
    const text = "第 1 页：先听\n第 2 页：再拍\n第 3 页：最后讲";
    const doc = new ScriptDocument(text, suggestScriptMapping(paragraphs(text, titles), 3));
    expect(doc.text(1)).toBe("先听");
    doc.change(2, "再听一遍");
    expect(doc.raw).toBe(text.replace("再拍", "再听一遍"));
    expect(doc.text(3)).toBe("最后讲");
  });
  it("ignores page numbers in fences and maps title anchors", () => {
    const text = "# 起点\n这里有个例子\n~~~\n第 3 页\n~~~\n# 节拍\n第二段\n# 结束\n末段";
    const rows = paragraphs(text, titles);
    const doc = new ScriptDocument(text, suggestScriptMapping(rows, 3));
    expect(rows.filter(row => row.page).map(row => row.page)).toEqual([1, 2, 3]);
    expect(doc.text(2)).toBe("第二段");
    expect(doc.text(1)).toContain("第 3 页");
  });
  it("preserves the next heading when filling an empty page", () => {
    const text = "## 第 1 页\r\n## 第 2 页\r\n你好\r\n## 第 3 页";
    const doc = new ScriptDocument(text, suggestScriptMapping(paragraphs(text, titles), 3));
    expect(doc.text(1)).toBe("");
    doc.change(1, "一");
    doc.change(1, "第一页");
    doc.change(3, "三");
    expect(doc.raw).toBe("## 第 1 页\r\n第一页\r\n## 第 2 页\r\n你好\r\n## 第 3 页\r\n三");
  });
  it("updates a shared paragraph only once and handles skipping and remapping", () => {
    const raw = "一\n二\n三\n四";
    const map = suggestScriptMapping(paragraphs(raw, titles), 3);
    const next = remap(map, 2, 4);
    expect(affectedPages(map, next, 2)).toEqual([1]);
    expect(() => remap(next, 3, 1)).toThrow();
    const doc = new ScriptDocument(raw, next);
    doc.change(2, "共同\n讲解");
    expect(doc.text(3)).toBe("共同\n讲解");
    expect(doc.raw).toBe("一\n二\n共同\n讲解");
    const skipped = new ScriptDocument(doc.raw, remap(doc.mapping, 2, 4, true));
    skipped.change(2, "不写入");
    expect(skipped.text(2)).toBe("");
    expect(skipped.text(3)).toBe("共同\n讲解");
    expect(skipped.raw).toBe(doc.raw);
  });
  it("rejects corrupt offsets, empty or binary files and unbounded mapping input", () => {
    expect(validMapping({ starts: [6, 1], skip: [] }, "a\nb", 2)).toBe(false);
    expect(validMapping({ starts: [0, 1], skip: [] }, "a\nb", 2)).toBe(false);
    for (const raw of ["", "  ", "\0", "a\n".repeat(2000)]) expect(() => paragraphs(raw, titles)).toThrow();
  });
});

function fixture() {
  const create = (path: string): TFile => Object.assign(new TFile(), {
    path, name: path, extension: path.split(".").at(-1), stat: { size: 0 }
  });
  const html = create("course.html");
  const note = create("notes.md");
  const docs = new Map<TFile, string>([[html, "HTML"], [note, sample]]);
  const storage = new Map<string, unknown>();
  const events = new Map<string, (f: TFile, old: string) => void>();
  const vault = {
    on: (event: string, listener: (f: TFile, old: string) => void) => events.set(event, listener),
    getAbstractFileByPath: (path: string) => [...docs.keys()].find(f => f.path === path),
    readBinary: vi.fn(async (file: TFile) => new TextEncoder().encode(docs.get(file)).buffer),
    process: vi.fn(async (file: TFile, fn: (value: string) => string) => {
      const result = fn(docs.get(file)!);
      docs.set(file, result);
      return result;
    })
  };
  const app = {
    vault,
    workspace: { containerEl: { win: { setTimeout: () => 1, clearTimeout: () => {} } } },
    loadLocalStorage: (key: string) => structuredClone(storage.get(key) ?? null),
    saveLocalStorage: (key: string, value: unknown) => { storage.set(key, structuredClone(value)); }
  };
  const plugin = { app, settings: {}, register: () => {}, registerEvent: () => {} } as unknown as HtmlStudioPlugin;
  registerCourseScripts(plugin);
  const store = ScriptStore.get(plugin, html);
  store.update(titles);
  return { plugin, html, note, store, docs, storage, vault, events };
}

describe("original manuscript writes", () => {
  it("does not create files on open, keeps the source per mode, and binds delayed changes to their original page", async () => {
    const f = fixture();
    const script = new CourseScript(f.plugin, f.html, () => {});
    script.update(1, titles, false);
    expect(script.original).toBe(false);
    expect(f.storage.size).toBe(0);
    f.store.link(await f.store.read(f.note), false);
    expect(script.canUse).toBe(true);
    const first = script.part!;
    script.update(2, titles, true);
    expect(script.original).toBe(false);
    script.update(2, titles, false);
    first.change("来自第一页");
    script.use();
    script.update(2, titles, true);
    expect(script.part?.text).toBe("三");
    await f.store.flush();
    expect(f.docs.get(f.note)).toBe(sample.replace("一\r\n二", "来自第一页"));
    expect(script.preview(3)).toBe("四");
    expect(JSON.stringify([...f.storage.values()])).not.toContain("来自第一页");
    expect(f.docs.get(f.html)).toBe("HTML");
    script.destroy();
  });
  it("preserves old page boundaries while a reopening deck reports one page", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    const plugin = { ...f.plugin } as HtmlStudioPlugin;
    const restored = new CourseScript(plugin, f.html, () => {});
    restored.update(1, ["正在加载"], false);
    await vi.waitFor(() => expect(restored.loading).toBe(false));
    expect(restored.part).toBeNull();
    expect(restored.status).toContain("页数");
    restored.update(2, titles, false);
    expect(restored.status).toBe("");
    expect(restored.part?.text).toBe("三");
    restored.destroy();
  });

  it("hides stale next-page text after an insertion until the page count matches again", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    const script = new CourseScript(f.plugin, f.html, () => {});
    script.update(1, titles, true);
    expect(script.preview(2)).toBe("三");
    script.update(1, ["起点", "新增页", "节拍", "结束"], true);
    const other = new CourseScript(f.plugin, f.html, () => {});
    other.update(1, titles, true);
    expect(other.preview(2)).toBe("三");
    expect(script.part).toBeNull();
    expect(script.preview(2)).toBe("");
    script.update(1, titles, true);
    expect(script.preview(2)).toBe("三");
    other.destroy();
    script.destroy();
  });

  it("keeps the focused editor when another app changes the manuscript", async () => {
    const f = fixture();
    const script = new CourseScript(f.plugin, f.html, () => {}, () => true);
    script.update(2, titles, false);
    f.store.link(await f.store.read(f.note), true);
    const part = script.part!;
    const external = sample.replace("三", "别人写的");
    f.docs.set(f.note, external);
    await f.store.reload();
    expect(script.status).toContain("别处");
    part.change("我正在输入");
    await f.store.flush();
    expect(script.part?.text).toBe("我正在输入");
    expect(f.docs.get(f.note)).toBe(external);
    script.destroy();
  });

  it("keeps a newer edit made during a slow save", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    f.vault.process.mockImplementationOnce(async (file, fn) => {
      await gate;
      const result = fn(f.docs.get(file)!);
      f.docs.set(file, result);
      return result;
    });
    f.store.change(1, "甲");
    const saving = f.store.flush();
    f.store.change(2, "乙");
    release();
    await saving;
    expect(f.docs.get(f.note)).toBe(sample.replace("一\r\n二", "甲").replace("三", "乙"));
    expect(f.store.dirty).toBe(false);
  });
  it("refuses an external change, journals edits for recovery, and discards only after explicit reload", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    f.store.change(2, "我的");
    const external = sample.replace("三", "他人的");
    f.docs.set(f.note, external);
    await f.store.flush();
    expect(f.docs.get(f.note)).toBe(external);
    expect(f.store.error).toContain("别处");
    const other = ScriptStore.get({ ...f.plugin } as HtmlStudioPlugin, f.html);
    other.update(titles);
    await vi.waitFor(() => expect(other.manuscript).not.toBeNull());
    expect(other.manuscript?.document.text(2)).toBe("我的");
    await other.flush(true);
    expect(f.docs.get(f.note)).toBe(external);
    await other.discardAndReload();
    expect(other.manuscript?.document.text(2)).toBe("他人的");
    expect(other.dirty).toBe(false);
  });

  it("restores saved manual boundaries and skipped pages when discarding a failed draft after restart", async () => {
    const f = fixture();
    const raw = "第一段\n第二段\n第三段\n第四段";
    f.docs.set(f.note, raw);
    f.store.link(await f.store.read(f.note), true);
    f.store.setMapping({ starts: [0, 8, 12], skip: [2] });
    f.vault.process.mockRejectedValueOnce(new Error("写入失败"));
    f.store.change(1, "未写入的草稿");
    await f.store.flush();
    expect(f.store.error).toContain("写入失败");
    const restored = ScriptStore.get({ ...f.plugin } as HtmlStudioPlugin, f.html);
    restored.update(titles);
    await vi.waitFor(() => expect(restored.manuscript?.document.text(1)).toBe("未写入的草稿"));
    await restored.discardAndReload();
    expect(restored.dirty).toBe(false);
    expect(restored.manuscript?.document.mapping).toEqual({ starts: [0, 8, 12], skip: [2] });
    expect(restored.manuscript?.document.text(1)).toBe("第一段\n第二段");
    expect(restored.manuscript?.document.text(2)).toBe("");
    expect(restored.manuscript?.document.text(3)).toBe("第四段");
    expect(f.docs.get(f.note)).toBe(raw);
  });

  it("restores the last successful write when the following edit fails during a slow save", async () => {
    const f = fixture();
    f.docs.set(f.note, "第一段\n第二段\n第三段\n第四段");
    f.store.link(await f.store.read(f.note), true);
    f.store.setMapping({ starts: [0, 8, 12], skip: [2] });
    f.store.change(1, "第一段刚改完");
    const saving = f.store.flush();
    f.store.change(1, "过长\n".repeat(2001));
    await saving;
    expect(f.store.error).toContain("2,000");
    await f.store.discardAndReload();
    expect(f.store.manuscript?.document.mapping).toEqual({ starts: [0, 7, 11], skip: [2] });
    expect(f.store.manuscript?.document.text(1)).toBe("第一段刚改完");
    expect(f.store.manuscript?.document.text(3)).toBe("第四段");
  });

  it("retains skipped pages but recomputes offsets when reloading an externally edited manuscript", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    const map = f.store.manuscript!.document.mapping;
    f.store.setMapping(remap(map, 2, map.starts[1]!, true));
    f.store.change(1, "我的草稿");
    const external = sample.replace("一\r\n二", "外部改动后变长的第一段").replace("四", "新的末段");
    f.docs.set(f.note, external);
    await f.store.flush();
    expect(f.store.error).toContain("别处");
    await f.store.discardAndReload();
    expect(f.store.manuscript?.document.mapping.skip).toEqual([2]);
    expect(f.store.manuscript?.document.text(2)).toBe("");
    expect(f.store.manuscript?.document.text(3)).toBe("新的末段");
    expect(f.docs.get(f.note)).toBe(external);
  });

  it("can reopen drafts from before separate saved offsets and keeps silent pages on discard", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    const map = f.store.manuscript!.document.mapping;
    f.store.setMapping(remap(map, 2, map.starts[1]!, true));
    f.vault.process.mockRejectedValueOnce(new Error("写入失败"));
    f.store.change(1, "旧版未保存的改动");
    await f.store.flush();
    const record = structuredClone(f.store.data);
    delete record.sources[0]!.savedMap;
    f.storage.set("zj-html-studio:course-scripts:1:" + f.html.path, record);
    const restored = ScriptStore.get({ ...f.plugin } as HtmlStudioPlugin, f.html);
    restored.update(titles);
    await vi.waitFor(() => expect(restored.manuscript?.document.text(1)).toBe("旧版未保存的改动"));
    await restored.discardAndReload();
    expect(restored.manuscript?.document.text(1)).toBe("一\n二");
    expect(restored.manuscript?.document.mapping.skip).toEqual([2]);
    expect(f.docs.get(f.note)).toBe(sample);
  });

  it("renames the association without writing to a replacement file", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    f.html.path = "new.html";
    f.events.get("rename")!(f.html, "course.html");
    f.note.path = "renamed.md";
    f.events.get("rename")!(f.note, "notes.md");
    expect(f.store.data.linked).toBe("renamed.md");
    f.store.change(3, "新名字");
    await f.store.flush();
    expect(f.docs.get(f.note)).toContain("新名字");
    f.docs.delete(f.note);
    const replacement = Object.assign(new TFile(), f.note);
    f.docs.set(replacement, "不得覆盖");
    f.store.change(2, "临时");
    await f.store.flush();
    expect(f.docs.get(replacement)).toBe("不得覆盖");
    expect(f.store.error).toContain("移");
  });
  it("flushes on close without leaking a reverted journal or losing a remark", async () => {
    const f = fixture();
    f.store.link(await f.store.read(f.note), true);
    f.store.change(1, "撤回这一句");
    f.store.data.remarks[1] = "老师私有";
    f.store.persist();
    f.store.change(1, "一\n二");
    await f.store.flush();
    expect(f.vault.process).not.toHaveBeenCalled();
    expect(JSON.stringify([...f.storage.values()])).not.toContain("撤回这一句");
    const script = new CourseScript(f.plugin, f.html, () => {});
    script.update(2, titles, false);
    script.part?.change("关闭前");
    script.destroy();
    await vi.waitFor(() => expect(f.docs.get(f.note)).toBe(sample.replace("三", "关闭前")));
    const restored = new CourseScript({ ...f.plugin } as HtmlStudioPlugin, f.html, () => {});
    restored.update(1, titles, true);
    await vi.waitFor(() => expect(restored.preview(2)).toBe("关闭前"));
    expect(restored.remark).toBe("老师私有");
    restored.destroy();
  });
  it("does not overwrite a newer draft or source if the local backup conflicts", async () => {
    const f = fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      f.store.link(await f.store.read(f.note), true);
      const stale = ScriptStore.get({ ...f.plugin } as HtmlStudioPlugin, f.html);
      stale.update(titles);
      await vi.waitFor(() => expect(stale.manuscript).not.toBeNull());
      f.store.change(1, "第一窗口");
      f.store.persist();
      stale.change(1, "第二窗口");
      await stale.flush();
      expect(stale.backupError).toContain("备份");
      expect(f.vault.process).not.toHaveBeenCalled();
      expect(JSON.stringify([...f.storage.values()])).toContain("第一窗口");
      expect(stale.manuscript?.document.text(1)).toBe("第二窗口");
    } finally { log.mockRestore(); }
  });
  it("does not link a different type or malformed encoding", async () => {
    const f = fixture();
    await expect(f.store.read(f.html)).rejects.toThrow();
    f.vault.readBinary.mockResolvedValueOnce(Uint8Array.from([255, 254]).buffer);
    await expect(f.store.read(f.note)).rejects.toThrow("UTF-8");
    expect(f.vault.process).not.toHaveBeenCalled();
  });
});
