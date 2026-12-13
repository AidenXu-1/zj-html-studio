import type { App, TFile } from "obsidian";

export type FeedbackMode = "original" | "new";

export interface Suggestion {
  page: number;
  number: number;
  author: string;
  text: string;
  title: string;
}

export interface FeedbackData {
  items: Suggestion[];
  drafts: Record<number, string>;
}

export function authorName(value: string): string {
  return value.trim().replace(/[\r\n]+/g, " ") || "我";
}

export function newFeedback(): FeedbackData {
  return { items: [], drafts: {} };
}

export function recordSuggestion(data: FeedbackData, page: number, title: string): Suggestion | null {
  const text = data.drafts[page];
  if (!text?.trim()) return null;
  const number = data.items.reduce((max, item) => item.page === page ? Math.max(max, item.number) : max, 0) + 1;
  const item = { page, number, author: "我", text, title };
  data.items.push(item);
  delete data.drafts[page];
  return item;
}

export function groupedFeedback(items: readonly Suggestion[]): Map<number, Suggestion[]> {
  const groups = new Map<number, Suggestion[]>();
  for (const item of items) {
    if (!groups.has(item.page)) groups.set(item.page, []);
    groups.get(item.page)?.push(item);
  }
  return new Map([...groups].sort(([a], [b]) => a - b));
}

export function feedbackMarkdown(
  fileName: string, titles: readonly string[], items: readonly Suggestion[],
  options: { mode?: FeedbackMode; time?: Date; drafts?: FeedbackData["drafts"] } = {}
): string {
  const groups = groupedFeedback(items);
  const output = [
    "# 《" + fileName.replace(/\.html?$/i, "") + "》课件修改清单",
    "课件 " + fileName + "　共 " + titles.length + " 页　涉及 " + groups.size + " 页　建议 " + items.length + " 条"
  ];
  if (options.time) output.push("导出时间 " + options.time.toLocaleString("zh-CN", { hour12: false }));
  if (items.length) {
    output.push(options.mode === "new"
      ? "**创建新版**　原课件、源文件和依赖资源保持不变。单文件另存为新文件，多文件课件复制到新目录后只改副本，不覆盖已有版本。带齐所需资源并校对相对路径，确保新版脱离原目录也能独立运行。"
      : "**原稿优化**　请直接在原课件上做最小改动，沿用原文件名和路径。若 HTML 由源文件生成，请修改源文件并按原流程更新同一份 HTML。");
    output.push("先核对原课件的页码和标题。缺少课件、源文件或素材时请先向我索取。页面不符或建议冲突时，保留争议部分并向我确认。",
      "只按下列编号修改，格式为「[原页码-页内编号] 建议人｜建议」。保留其余内容、版式和互动。");
    for (const [page, rows] of groups) {
      output.push("## 第 " + page + " 页 · " + (titles[page - 1] || rows[0]?.title || "未命名"));
      for (const item of rows) {
        const changed = item.title && item.title !== titles[page - 1] ? "（记录时页面为「" + item.title + "」，请先确认）" : "";
        const text = item.text.replace(/\r\n?/g, "\n").replaceAll("\n", "\n  ");
        output.push("- [" + page + "-" + item.number + "] " + authorName(item.author) + "｜" + changed + text);
      }
    }
    output.push("## 交付与核对",
      "1. 打开修改后的 HTML，检查相关页面的排版、资源加载、翻页和互动，交付可授课的课件并注明入口文件。请勿在授课画面中显示批注、建议人或修改标记。",
      "2. 在回复里另附 Markdown「修改回执」，逐条沿用原编号和建议人，不重排、不漏项。仅对实际改好并核验过的建议划线，格式为「[原编号] 建议人｜~~原建议~~ → 修改位置、改前和改后」。",
      "3. 未改、仅给出方案或无法核实的条目保留原文，不划线，不声称已改好，说明原因和待确认事项。请勿改动 HTML Studio 里的意见记录。");
  }
  if (options.drafts && Object.keys(options.drafts).length) {
    output.push("## 草稿备份（仅供存档，请勿执行）");
    for (const [page, text] of Object.entries(options.drafts)) {
      output.push("第 " + page + " 页 · " + (titles[Number(page) - 1] || "未命名") + "\n\n    " + text.replace(/\r\n?/g, "\n").replaceAll("\n", "\n    "));
    }
  }
  return output.join("\n\n") + "\n";
}

type Storage = Pick<App, "loadLocalStorage" | "saveLocalStorage">;
const keyFor = (path: string): string => "zj-html-studio:feedback:v1:" + path;

function validData(value: unknown): value is FeedbackData {
  if (!value || typeof value !== "object") return false;
  const { items, drafts } = value as Partial<FeedbackData>;
  const valid = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
  return Array.isArray(items) && items.every((item: Suggestion) =>
    item && valid(item.page) && valid(item.number) && typeof item.title === "string"
    && typeof item.author === "string" && typeof item.text === "string")
    && !!drafts && typeof drafts === "object" && !Array.isArray(drafts)
    && Object.entries(drafts).every(([page, text]) => valid(Number(page)) && typeof text === "string");
}

/** Each view owns a snapshot. Never let a stale window overwrite a more recent save. */
export class FeedbackRecord {
  data = newFeedback();
  error = "";
  private baseline: string | undefined;

  constructor(private readonly storage: Storage, private readonly file: Pick<TFile, "path">) {
    try {
      const saved: unknown = storage.loadLocalStorage(keyFor(file.path));
      if (saved != null && !validData(saved)) throw new Error("Invalid feedback data");
      this.data = saved ?? newFeedback();
      this.baseline = JSON.stringify(saved ?? null);
    } catch {
      this.error = "无法读取原有意见。请先导出本窗口的内容，原有记录不会被覆盖。";
    }
  }

  save(): boolean {
    if (this.baseline === undefined) return false;
    try {
      const key = keyFor(this.file.path);
      if (JSON.stringify(this.storage.loadLocalStorage(key) ?? null) !== this.baseline) {
        this.error = "另一窗口已更新意见。请导出本窗口的意见，再重新打开课件。";
        return false;
      }
      const value = this.data.items.length || Object.keys(this.data.drafts).length ? this.data : null;
      const next = JSON.stringify(value);
      if (next !== this.baseline) {
        this.storage.saveLocalStorage(key, value);
        this.baseline = next;
      }
      this.error = "";
      return true;
    } catch {
      this.error = "无法暂存意见。请先导出 Markdown，关闭窗口会丢失未保存的内容。";
      return false;
    }
  }

  clear(): boolean {
    const previous = this.data;
    this.data = newFeedback();
    if (this.save()) return true;
    this.data = previous;
    return false;
  }
}

/** A vault rename may occur without an open HTML view. Write the new copy first. */
export function moveFeedback(storage: Storage, from: string, to: string): boolean {
  if (from === to) return true;
  const previous: unknown = storage.loadLocalStorage(keyFor(from));
  if (previous == null) return true;
  if (storage.loadLocalStorage(keyFor(to)) != null) return false;
  storage.saveLocalStorage(keyFor(to), previous);
  storage.saveLocalStorage(keyFor(from), null);
  return true;
}
