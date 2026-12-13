import { FuzzySuggestModal, Modal, Notice, TFile, type App, type Menu } from "obsidian";
import type HtmlStudioPlugin from "../main";
import { exportCourseMarkdown } from "./course-export";
import { affectedPages, paragraphs, remap, type ScriptMapping } from "./course-script-map";
import { ScriptStore } from "./course-script-store";
import { MAX_LECTURE_NOTE_BYTES, parseLectureNote } from "./lecture-note";

export { registerCourseScripts } from "./course-script-store";

interface ScriptPart {
  key: string;
  text: string;
  shared: string;
  change(text: string): void;
}

class ManuscriptPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly choose: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("搜索库中的 .md 或 .txt 讲稿…");
  }
  getItems(): TFile[] {
    return this.app.vault.getFiles().filter(file => /^(md|txt)$/i.test(file.extension));
  }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

function button(parent: HTMLElement, text: string, run: () => void, cls = ""): HTMLButtonElement {
  const el = parent.createEl("button", { text, cls });
  el.addEventListener("click", run);
  return el;
}

function describe(error: unknown): void {
  new Notice(error instanceof Error ? error.message : "讲稿读取失败，请检查文件后再试。");
}

/** Only teacher-owned UI is given this handle. The deck never receives a path,
 * manuscript text, notes, or a callable save action. */
export class CourseScript {
  private readonly store: ScriptStore;
  private page = 1;
  private pageCount = 0;
  private teaching = false;
  private destroyed = false;
  private dialog: Modal | null = null;
  private undo: Notice | null = null;

  constructor(private readonly plugin: HtmlStudioPlugin, private readonly file: TFile, private readonly changed: () => void,
    private readonly editing: () => boolean = () => false) {
    this.store = ScriptStore.get(plugin, file);
    this.store.listeners.add(changed);
    this.store.editing.add(editing);
  }

  update(page: number, titles: readonly string[], teaching: boolean): void {
    this.page = page;
    this.pageCount = titles.length;
    this.teaching = teaching;
    this.store.update(titles);
  }

  destroy(): void {
    this.destroyed = true;
    this.dialog?.close();
    this.undo?.hide();
    this.store.listeners.delete(this.changed);
    this.store.editing.delete(this.editing);
    this.store.release();
  }

  get original(): boolean {
    const data = this.store.data;
    return !!data.linked && (this.teaching ? data.live : data.prep);
  }

  get linked(): boolean { return !!this.store.data.linked; }
  get path(): string { return this.store.data.linked; }
  get name(): string { return this.original ? "讲稿 · " + (this.path.split("/").pop() ?? "").replace(/\.(md|txt)$/i, "") : "讲稿"; }
  get canUse(): boolean { return this.linked && !this.teaching && this.store.data.live !== this.store.data.prep; }
  get remark(): string { return this.store.data.remarks[this.page] ?? ""; }
  get loading(): boolean { return this.original && this.store.loading && !this.store.manuscript; }
  private get pageCountChanged(): boolean {
    const entry = this.store.manuscript;
    return !!entry && this.pageCount !== entry.document.mapping.starts.length;
  }
  get status(): string {
    if (this.store.backupError) return this.store.backupError;
    if (!this.original) return "";
    if (this.pageCountChanged) return "课件页数已变，请重新关联讲稿并核对配页。";
    return this.store.error;
  }

  get part(): ScriptPart | null {
    const page = this.page;
    const entry = this.store.manuscript;
    if (!this.original || !entry || this.pageCountChanged) return null;
    const doc = entry.document;
    const { starts, skip } = doc.mapping;
    if (skip.includes(page) || starts[page - 1] === undefined) return null;
    const same = starts.flatMap((n, i) => n === starts[page - 1] && !skip.includes(i + 1) ? [i + 1] : []);
    const generation = this.store.generation;
    return {
      key: JSON.stringify([this.path, generation, page]),
      text: doc.text(page),
      shared: same.length > 1 ? "第 " + same[0] + " 至 " + same.at(-1) + " 页共用这段讲稿" : "",
      change: text => {
        if (this.destroyed || this.store.generation !== generation) return;
        this.store.change(page, text, this.changed);
      }
    };
  }

  preview(page: number): string {
    if (!this.original || this.pageCountChanged) return "";
    return this.store.manuscript?.document.text(page) ?? "";
  }

  use(): void {
    if (this.canUse) this.switchSource(this.original, true);
  }

  private switchSource(original: boolean, live: boolean): void {
    if (live) this.store.data.live = original;
    else this.store.data.prep = original;
    if (this.store.persist() && live) new Notice("已设为讲课稿");
    this.store.notify();
  }

  addMenu(menu: Menu): void {
    const hasNote = !!this.plugin.settings.lectureNotes?.[this.file.path];
    const hasOriginal = !!this.store.manuscript;
    const add = (label: string, icon: string, callback: () => void): void => {
      menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(callback));
    };
    if (!this.teaching) add(this.linked ? "更换讲稿…" : "关联讲稿…", "file-input", () => this.choose());
    else if (this.linked && (hasNote || !this.original)) {
      add(this.original ? "使用逐页写的讲稿" : "使用文件讲稿", "file-text", () => this.switchSource(!this.original, true));
    }
    if (this.original ? hasOriginal : hasNote) add("导出讲稿…", "download", () => { void this.showExport(); });
    const pending = this.store.data.sources.find(item => item.path === this.path)?.pending;
    if (this.original && !hasOriginal && pending !== undefined) {
      add("导出未保存的讲稿", "download", () => { void exportCourseMarkdown(this.plugin, this.file, "讲稿草稿", pending); });
    }
    if (!this.remark.trim()) add("添加临场备注", "bookmark", () => this.editRemark());
    if (this.store.backupError && !this.store.dirty) {
      add("重试备份", "rotate-cw", () => { this.store.persist(); this.store.notify(); });
    }
    if (this.original && (this.store.error || this.store.backupError && this.store.dirty)) {
      if (this.store.dirty) {
        add("重试保存", "rotate-cw", () => { void this.store.flush(true); });
        add("重新读取原稿…", "file-text", () => this.confirmReload());
      } else add("重新读取原稿", "rotate-cw", () => { void this.store.reload(); });
    }
  }

  private modal(title: string): Modal {
    this.dialog?.close();
    const dialog = new Modal(this.plugin.app);
    this.dialog = dialog;
    dialog.setTitle(title);
    dialog.modalEl.addClass("html-studio-script-dialog");
    dialog.onClose = () => { if (this.dialog === dialog) this.dialog = null; };
    return dialog;
  }

  editRemark(): void {
    const page = this.page;
    const dialog = this.modal("第 " + page + " 页 · 临场备注");
    const field = dialog.contentEl.createEl("textarea", {
      cls: "html-studio-script-remark",
      attr: { rows: "4", placeholder: "如，先让大家举手，再揭晓。", "aria-label": "临场备注" }
    });
    const before = this.remark;
    field.value = before;
    const apply = (): void => {
      if (field.value.trim()) this.store.data.remarks[page] = field.value;
      else delete this.store.data.remarks[page];
      this.store.persist();
      this.store.notify();
    };
    field.addEventListener("input", apply);
    field.addEventListener("keydown", e => {
      if (e.isComposing || e.shiftKey || e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { field.value = before; apply(); }
      dialog.close();
    });
    dialog.open();
    field.focus();
  }

  private choose(): void {
    const pick = (): void => {
      this.dialog?.close();
      this.dialog = new ManuscriptPicker(this.plugin.app, file => { void this.associate(file); });
      this.dialog.open();
    };
    const { data } = this.store;
    if (!this.linked && !data.sources.length) { pick(); return; }
    const dialog = this.modal(this.linked ? "更换讲稿" : "关联讲稿");
    const list = dialog.contentEl.createDiv("html-studio-script-list");
    if (this.original) {
      button(list, this.plugin.settings.lectureNotes?.[this.file.path] ? "继续写逐页稿" : "从空白逐页写", () => {
        dialog.close();
        this.switchSource(false, false);
      });
    }
    for (const item of data.sources) {
      if (this.original && item.path === this.path) continue;
      const file = this.plugin.app.vault.getAbstractFileByPath(item.path);
      if (!(file instanceof TFile)) {
        const pending = item.pending;
        if (pending !== undefined) button(list, "导出未保存的讲稿 · " + item.path, () => {
          dialog.close();
          void exportCourseMarkdown(this.plugin, this.file, "讲稿草稿", pending);
        });
        continue;
      }
      button(list, file.path, () => {
        dialog.close();
        if (file.path === this.path) this.switchSource(true, false);
        else void this.associate(file);
      });
    }
    const actions = dialog.contentEl.createDiv("html-studio-script-actions");
    if (this.linked) button(actions, "解除关联", () => {
      const confirm = this.modal("解除讲稿关联？");
      confirm.contentEl.createEl("p", { text: "将切回逐页稿。原文件和配页记录都保留。" });
      button(confirm.contentEl.createDiv("html-studio-script-actions"), "解除关联", () => {
        confirm.close();
        this.store.link(null, false);
      }, "mod-warning");
      confirm.open();
    });
    button(actions, "选择讲稿文件…", pick, "mod-cta");
    dialog.open();
  }

  private async associate(file: TFile): Promise<void> {
    const generation = this.store.generation;
    try {
      await this.store.flush();
      if (this.store.dirty) throw new Error("当前讲稿还有未保存的改动，请先导出副本并核对。");
      const candidate = await this.store.read(file);
      if (this.destroyed || this.store.generation !== generation) return;
      const dialog = this.modal("关联讲稿");
      const el = dialog.contentEl;
      el.createEl("strong", { text: file.path });
      el.createEl("p", { text: "第 " + this.page + " 页 · " + (this.store.titles[this.page - 1] ?? "") });
      el.createDiv({ cls: "html-studio-script-example", text: candidate.document.text(this.page) || "这页没有正文。" });
      el.createEl("p", { text: "按页码、标题和段落匹配，可在「配页」调整。右栏改字会直接写回这份文件。" });
      const actions = el.createDiv("html-studio-script-actions");
      const apply = (live: boolean): void => {
        if (this.destroyed || generation !== this.store.generation) { dialog.close(); return; }
        dialog.close();
        this.store.link(candidate, live);
      };
      const hasNotes = !!this.plugin.settings.lectureNotes?.[this.file.path];
      if (hasNotes) button(actions, "只备课时查看", () => apply(false));
      button(actions, hasNotes ? "讲课也用这份" : "关联并用于讲课", () => apply(true), "mod-cta");
      dialog.open();
    } catch (error) { if (!this.destroyed) describe(error); }
  }

  private confirmReload(): void {
    const dialog = this.modal("重新读取原稿？");
    dialog.contentEl.createEl("p", { text: "这会放弃尚未写入的改动。请先用「导出讲稿」保留草稿副本。" });
    const actions = dialog.contentEl.createDiv("html-studio-script-actions");
    button(actions, "导出讲稿", () => { void this.showExport(); });
    button(actions, "放弃草稿并重读", () => {
      dialog.close();
      void this.store.discardAndReload();
    }, "mod-warning");
    dialog.open();
  }

  pair(): void {
    const entry = this.store.manuscript;
    if (!entry || !this.original) return;
    const page = this.page;
    const doc = entry.document;
    const before = doc.mapping;
    const at = before.starts[page - 1];
    if (at === undefined || this.pageCountChanged) { new Notice("请重新关联并核对页数。"); return; }
    const lower = before.starts[page - 2] ?? 0;
    const silent = before.skip.includes(page);
    const dialog = this.modal("第 " + page + " 页从哪里开始讲");
    const el = dialog.contentEl;
    el.createEl("p", { text: "请选择第一段。配页只调整讲稿范围，原文保持不变。" });
    const list = el.createDiv("html-studio-script-list");
    const impact = el.createDiv({ cls: "html-studio-script-impact", attr: { role: "status" } });
    const actions = el.createDiv("html-studio-script-actions");
    let choice = before;
    const apply = (map: ScriptMapping): void => {
      dialog.close();
      if (entry !== this.store.manuscript || entry.document !== doc || before !== doc.mapping) {
        new Notice("稿件刚有改动，请重新配页。");
        return;
      }
      this.store.setMapping(map);
      const applied = entry.document;
      const generation = this.store.generation;
      const notice = el.doc.adoptNode(createFragment());
      notice.createSpan({ text: "已调整第 " + page + " 页　" });
      button(notice.createSpan(), "撤销", () => {
        this.undo?.hide();
        if (generation !== this.store.generation || applied.mapping !== map || this.destroyed) {
          new Notice("讲稿已有新改动，请重新配页。");
          return;
        }
        this.store.setMapping(before);
      });
      this.undo?.hide();
      this.undo = new Notice(notice, 6000);
    };
    button(actions, silent ? "恢复本页稿" : "这页不用稿", () => apply(remap(before, page, at, !silent)));
    const confirm = button(actions, "确认配页", () => apply(choice), "mod-cta");
    const select = (offset: number, line: number, row: HTMLButtonElement): void => {
      list.querySelector("[aria-current]")?.removeAttribute("aria-current");
      row.setAttribute("aria-current", "true");
      choice = remap(before, page, offset);
      confirm.disabled = at === offset;
      const affected = affectedPages(before, choice, page);
      const more = affected.length > 4 ? " 等 " + affected.length + " 页" : " 页";
      const shared = choice.starts.filter(start => start === offset).length;
      impact.setText("本页从第 " + line + " 段开始。" + (shared > 1 ? "共 " + shared + " 页从这里开始。" : "")
        + (affected.length ? "第 " + affected.slice(0, 4).join("、") + more + "的范围也会变化。" : "其他页保持原样。"));
    };
    confirm.disabled = true;
    try {
      const rows = paragraphs(doc.raw, this.store.titles);
      rows.forEach(({ offset, text }, i) => {
        if (offset < lower) return;
        const row = button(list, (i + 1) + "　" + (offset === lower && page > 1 ? "沿用上页 · " : "") + text.slice(0, 120), () => select(offset, i + 1, row));
        if (offset === at) select(offset, i + 1, row);
      });
    } catch (error) { describe(error); return; }
    dialog.open();
    list.querySelector("[aria-current]")?.scrollIntoView({ block: "center" });
  }

  private async showExport(): Promise<void> {
    try {
      const page = this.page;
      const entry = this.store.manuscript;
      let content: string;
      let start: number;
      let end: number;
      let title: string;
      if (this.original && entry) {
        content = entry.document.raw;
        const starts = entry.document.mapping.starts;
        start = starts[page - 1] ?? 0;
        end = starts.find(offset => offset > start) ?? content.length;
        title = entry.file.name;
      } else {
        await this.plugin.presenter.notes.flush();
        const pending = this.plugin.presenter.notes.unsavedPage(this.file);
        if (pending) throw new Error("第 " + pending + " 页讲稿尚未保存，请先核对后再导出。");
        const path = this.plugin.settings.lectureNotes?.[this.file.path];
        const note = path ? this.plugin.app.vault.getAbstractFileByPath(path) : null;
        if (!(note instanceof TFile) || note.stat.size > MAX_LECTURE_NOTE_BYTES) throw new Error("请在讲义库中核对这份逐页稿。");
        const raw = await this.plugin.app.vault.read(note);
        const { sections, duplicatePages } = parseLectureNote(raw);
        if (duplicatePages.size) throw new Error("讲义里有重复的分页标题，请先核对原文再导出。");
        if (sections.size) {
          const blocks = Array.from(sections.values()).map(s => "## 第 " + s.page + " 页　" + s.title + "\n\n" + s.markdown + "\n\n");
          const index = Array.from(sections.keys()).indexOf(page);
          start = index < 0 ? 0 : blocks.slice(0, index).join("").length;
          end = start + (blocks[index]?.length ?? 0);
          content = blocks.join("");
        } else { content = raw; start = 0; end = 0; }
        title = note.name;
      }
      if (this.destroyed) return;
      const dialog = this.modal("导出讲稿");
      const el = dialog.contentEl;
      el.createEl("strong", { text: title });
      const body = el.createDiv("html-studio-script-preview");
      body.createSpan({ text: content.slice(0, start) });
      const current = body.createSpan({ text: content.slice(start, end), cls: "is-current" });
      body.createSpan({ text: content.slice(end) });
      el.createEl("p", { text: "只含讲稿，临场备注和修改意见单独保存。" });
      const actions = el.createDiv("html-studio-script-actions");
      const locate = (): void => current.scrollIntoView({ block: "center" });
      button(actions, "回到第 " + page + " 页", locate);
      button(actions, "导出副本", () => {
        dialog.close();
        void exportCourseMarkdown(this.plugin, this.file, "讲稿", content);
      }, "mod-cta").disabled = !content.trim();
      dialog.open();
      locate();
    } catch (error) { describe(error); }
  }
}
