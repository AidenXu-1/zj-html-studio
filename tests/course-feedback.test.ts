import { describe, expect, it } from "vitest";
import {
  authorName, FeedbackRecord, feedbackMarkdown, groupedFeedback, moveFeedback, newFeedback, recordSuggestion
} from "../src/presentation/course-feedback-model";

function fixture(path = "课程/课件.html") {
  const values = new Map<string, unknown>();
  const storage = {
    loadLocalStorage(key: string) { return structuredClone(values.get(key) ?? null); },
    saveLocalStorage(key: string, value: unknown) {
      if (value === null) values.delete(key);
      else values.set(key, structuredClone(value));
    }
  };
  const file = { path };
  const open = () => new FeedbackRecord(storage, file);
  return { file, storage, values, open };
}

describe("per-course feedback", () => {
  it("keeps per-page drafts, authors and a stable item number when deleting earlier entries", () => {
    const f = fixture();
    const record = f.open();
    record.data.drafts[2] = "留到下次继续写";
    record.data.drafts[1] = "   ";
    expect(recordSuggestion(record.data, 1, "开场")).toBeNull();
    record.data.drafts[1] = "把开头往前挪。";
    expect(recordSuggestion(record.data, 1, "开场")).toMatchObject({ page: 1, number: 1, author: "我" });
    record.data.drafts[1] = "原文";
    const second = recordSuggestion(record.data, 1, "开场")!;
    second.author = authorName(" 林老师 ");
    second.text = "直接修改后";
    record.data.items.shift();
    expect(record.save()).toBe(true);
    const restored = f.open();
    expect(restored.data).toEqual({
      items: [{ page: 1, number: 2, text: "直接修改后", title: "开场", author: "林老师" }],
      drafts: { 2: "留到下次继续写" }
    });
    restored.data.drafts[1] = "第三条";
    expect(recordSuggestion(restored.data, 1, "开场")?.number).toBe(3);
    expect(authorName("  \n ")).toBe("我");
  });

  it("isolates courses with identical filenames and clears only this lesson", () => {
    const f = fixture();
    const record = f.open();
    record.data.drafts[3] = "这份课件";
    expect(record.save()).toBe(true);
    const otherFile = { path: "另一个目录/课件.html" };
    const other = new FeedbackRecord(f.storage, otherFile);
    expect(other.data.drafts).toEqual({});
    other.data.drafts[3] = "别的课件";
    expect(other.save()).toBe(true);
    expect(record.clear()).toBe(true);
    expect(record.data).toEqual(newFeedback());
    expect(f.open().data).toEqual(newFeedback());
    expect(new FeedbackRecord(f.storage, otherFile).data.drafts[3]).toBe("别的课件");
  });

  it("preserves a newer save and both local drafts on simultaneous edits or stale clear", () => {
    const f = fixture();
    const first = f.open(), second = f.open();
    first.data.drafts[3] = "内容 A";
    second.data.drafts[3] = "内容 B";
    expect(first.save()).toBe(true);
    expect(second.save()).toBe(false);
    expect(second.error).toContain("另一窗口");
    expect(second.clear()).toBe(false);
    expect(f.open().data.drafts[3]).toBe("内容 A");
    expect(second.data.drafts[3]).toBe("内容 B");
  });

  it("does not clear in memory when storage is full or overwrite unreadable data", () => {
    const f = fixture();
    const record = f.open();
    record.data.drafts[3] = "课件草稿";
    expect(record.save()).toBe(true);
    const key = [...f.values.keys()][0]!;
    f.storage.saveLocalStorage = () => { throw new Error("quota"); };
    expect(record.clear()).toBe(false);
    expect(record.data.drafts[3]).toBe("课件草稿");
    expect(record.error).toContain("无法暂存");
    f.values.set(key, { items: [null], drafts: [] });
    const invalid = f.open();
    expect(invalid.error).toContain("无法读取");
    expect(invalid.clear()).toBe(false);
    expect(f.values.get(key)).toEqual({ items: [null], drafts: [] });
  });

  it("follows renamed files and does not overwrite an existing destination", () => {
    const f = fixture();
    const active = f.open();
    active.data.drafts[8] = "内容";
    expect(active.save()).toBe(true);
    const oldPath = f.file.path;
    f.file.path = "新课件.html";
    expect(moveFeedback(f.storage, oldPath, f.file.path)).toBe(true);
    expect(f.open().data.drafts[8]).toBe("内容");
    expect(new FeedbackRecord(f.storage, { path: oldPath }).data.drafts).toEqual({});
    active.data.drafts[2] = "改名后继续写";
    expect(active.save()).toBe(true);
    const previous = new FeedbackRecord(f.storage, { path: oldPath });
    previous.data.drafts[1] = "新内容";
    previous.save();
    expect(moveFeedback(f.storage, f.file.path, oldPath)).toBe(false);
    expect(f.open().data.drafts[2]).toBe("改名后继续写");
    expect(new FeedbackRecord(f.storage, { path: oldPath }).data.drafts[1]).toBe("新内容");
  });
});

describe("feedback handoff", () => {
  it("defaults to small changes in the existing source and does not request a separate version", () => {
    const data = newFeedback();
    data.drafts[1] = "把标题左移";
    recordSuggestion(data, 1, "开场");
    const prompt = feedbackMarkdown("课件.html", ["开场"], data.items);
    expect(prompt).toBe(feedbackMarkdown("课件.html", ["开场"], data.items, { mode: "original" }));
    expect(prompt).toContain("原稿优化");
    expect(prompt).toContain("直接在原课件");
    expect(prompt).toContain("最小改动");
    expect(prompt).not.toContain("新版");
  });

  it("does not issue work instructions when archiving drafts alone", () => {
    const text = feedbackMarkdown("课件.html", ["开场"], [], { mode: "new", drafts: { 1: "待讨论" } });
    expect(text).toContain("草稿备份（仅供存档，请勿执行）");
    expect(text).toContain("待讨论");
    expect(text).not.toMatch(/原稿优化|创建新版|修改回执/);
  });

  it.each(["original", "new"] as const)("uses the %s instructions and exact scope across copy and export", (mode) => {
    const data = newFeedback();
    const titles = ["开场", "听节奏", "哪一段少了一拍？", "揭晓"];
    data.drafts[4] = "揭晓时分步显示。";
    const fourth = recordSuggestion(data, 4, titles[3]!)!;
    fourth.author = "小周";
    data.drafts[3] = "不选这条";
    recordSuggestion(data, 3, titles[2]!);
    data.drafts[3] = "试听结束后，\n留下标记。";
    const second = recordSuggestion(data, 3, titles[2]!)!;
    second.author = "林老师";
    data.drafts[1] = "不应复制的草稿";
    const selected = [fourth, second];
    const time = new Date();
    const full = feedbackMarkdown("听节奏.html", titles, data.items, { mode });
    const partial = feedbackMarkdown("听节奏.html", titles, selected, { mode });
    const selectedFile = feedbackMarkdown("听节奏.html", titles, selected, { mode, time });
    const archive = feedbackMarkdown("听节奏.html", titles, data.items, { mode, time, drafts: data.drafts });
    expect([...groupedFeedback(data.items).keys()]).toEqual([3, 4]);
    expect(full).toContain("不选这条");
    expect(archive).toContain("草稿备份（仅供存档，请勿执行）");
    expect(archive).toContain("不应复制的草稿");
    expect(full).not.toContain("不应复制的草稿");
    for (const text of [partial, selectedFile]) {
      expect(text).not.toMatch(/不选这条|不应复制的草稿|第 1 页/);
      expect(text).toContain("涉及 2 页　建议 2 条");
    }
    for (const text of [partial, full, selectedFile, archive]) {
      if (mode === "new") {
        expect(text).toContain("创建新版");
        expect(text).toContain("原课件、源文件和依赖资源保持不变");
        expect(text).toContain("不覆盖");
        expect(text).toContain("独立运行");
        expect(text).not.toContain("原稿优化");
      } else {
        expect(text).toContain("原稿优化");
        expect(text).not.toContain("新版");
      }
      expect(text).toContain("只按下列编号修改");
      expect(text).toContain("先向我索取");
      expect(text).toContain("[3-2] 林老师｜试听结束后，\n  留下标记。");
      expect(text).toContain("[4-1] 小周｜揭晓时分步显示。");
      expect(text.indexOf("[3-2]")).toBeLessThan(text.indexOf("[4-1]"));
      expect(text).toContain("修改回执");
      expect(text).toContain("~~原建议~~");
      expect(text).toContain("请勿在授课画面中显示");
      expect(text).toContain("无法核实的条目保留原文，不划线");
      expect(text).not.toMatch(/已完成|待修改/);
    }
    expect(data.items).toHaveLength(3);
  });

  it("retains prior titles as a mismatch warning if a newer deck dropped pages", () => {
    const data = newFeedback();
    data.drafts[6] = "调整结尾";
    recordSuggestion(data, 6, "结束");
    const text = feedbackMarkdown("课程.htm", ["开头"], data.items);
    expect(text).toContain("[6-1] 我｜（记录时页面为「结束」，请先确认）调整结尾");
    expect(text).not.toContain("undefined");
  });
});
