import { Menu, Modal, Notice, setIcon, TFolder, type TFile } from "obsidian";
import type HtmlStudioPlugin from "../main";
import {
  authorName, FeedbackRecord, feedbackMarkdown, groupedFeedback, moveFeedback, recordSuggestion,
  type FeedbackMode, type Suggestion
} from "./course-feedback-model";
import { exportCourseMarkdown } from "./course-export";

export function registerCourseFeedback(plugin: HtmlStudioPlugin): void {
  const { app } = plugin;
  plugin.registerEvent(app.vault.on("rename", (file, oldPath) => {
    const paths = file instanceof TFolder
      ? app.vault.getFiles().filter(item => item.path.startsWith(file.path + "/") && /\.html?$/i.test(item.name)).map(item => item.path)
      : [file.path];
    try {
      let conflict = false;
      for (const path of paths) {
        if (!moveFeedback(app, oldPath + path.slice(file.path.length), path)) conflict = true;
      }
      if (conflict) new Notice("新位置已有修改意见。已保留两处记录，请分别核对。");
    } catch {
      new Notice("意见未能随课件改名。原位置的记录已保留。");
    }
  }));
}

function action(parent: HTMLElement, cls: string, label: string, run: (event: MouseEvent) => void, icon?: string, iconOnly = false): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "hs-fb-" + cls, type: "button", attr: { "aria-label": label }
  });
  if (icon) setIcon(button, icon);
  if (iconOnly) button.title = label;
  else button.createSpan({ text: label });
  button.addEventListener("click", run);
  return button;
}

function renderNumber(row: HTMLElement, item: Suggestion): void {
  row.createSpan({ cls: "hs-fb-number", text: String(item.number).padStart(2, "0") });
}

const panels = new WeakMap<HtmlStudioPlugin, Set<CourseFeedback>>();

/** Teacher-side controls only. Nothing here is sent to the HTML or the projection frame. */
export class CourseFeedback {
  private file: TFile | null = null;
  private record!: FeedbackRecord;
  private page = 0;
  private titles: readonly string[] = [];
  private menu: Menu | null = null;
  private dialog: Modal | null = null;
  private mode: FeedbackMode = "original";
  private list!: HTMLElement;
  private readout!: HTMLElement;

  constructor(
    private readonly host: HTMLElement, private readonly plugin: HtmlStudioPlugin,
    private readonly jump?: (page: number) => void
  ) {
    host.addClass("html-studio-feedback");
    if (!panels.has(plugin)) panels.set(plugin, new Set());
    panels.get(plugin)?.add(this);
  }

  update(file: TFile, current: number, titles: readonly string[]): void {
    const changed = file !== this.file;
    const lengthChanged = titles.length !== this.titles.length;
    this.titles = titles;
    if (!changed && this.page === current && !lengthChanged) return;
    this.menu?.hide();
    if (changed) {
      this.dialog?.close();
      this.file = file;
      this.mode = "original";
      this.record = new FeedbackRecord(this.plugin.app, file);
    }
    this.page = current;
    this.render();
  }

  destroy(): void {
    this.menu?.hide();
    this.dialog?.close();
    this.file = null;
    panels.get(this.plugin)?.delete(this);
    this.host.empty();
    this.host.removeClass("html-studio-feedback");
  }

  private save(clear = false): boolean {
    const previousError = this.record.error;
    const saved = clear ? this.record.clear() : this.record.save();
    if (previousError !== this.record.error) this.updateWarning();
    if (!saved) {
      if (this.record.error !== previousError || clear) new Notice(this.record.error);
      return false;
    }
    // Other idle views follow immediately. An active writer keeps its own text
    // and the storage guard prevents either window from replacing the other's work.
    for (const other of panels.get(this.plugin) ?? []) {
      if (other === this || !other.file || other.file.path !== this.file?.path || other.record.error) continue;
      if (other.host.contains(other.host.doc.activeElement) && other.host.doc.hasFocus()) continue;
      other.dialog?.close();
      other.menu?.hide();
      other.record = new FeedbackRecord(this.plugin.app, other.file);
      other.render(other.list.scrollTop);
    }
    return true;
  }

  private updateWarning(): void {
    this.readout.hidden = !this.record.error;
    this.readout.title = this.record.error;
    this.readout.setAttribute("aria-label", this.record.error);
  }

  private render(offset = 0, added = false): void {
    const data = this.record.data;
    const page = this.page;
    const items = data.items.filter(item => item.page === page);
    this.host.empty();
    const root = this.host.createEl("section", {
      cls: "hs-fb-panel", attr: { "aria-label": "第 " + page + " 页的修改意见" }
    });
    const head = root.createDiv({ cls: "hs-fb-heading" });
    // Some vault themes give bold text a warning colour intended for notes.
    const label = head.createSpan({ cls: "hs-fb-title", attr: { role: "heading", "aria-level": "3" } });
    setIcon(label.createSpan(), "message-square");
    label.createSpan({ text: "本页意见" });
    if (items.length) label.createSpan({ cls: "hs-fb-count", text: String(items.length) });
    this.readout = action(head, "warning", "未暂存", () => new Notice(this.record.error), "alert-circle", true);
    this.updateWarning();
    this.renderMode(head);
    const commands = head.createDiv({ cls: "hs-fb-commands" });
    const choose = action(commands, "all", "先改这些", () => this.choose(), "list-checks");
    choose.title = "选择要复制或导出的意见";
    const send = action(commands, "send", "全部发给AI", () => { void this.copy(data.items); }, "send");
    send.title = data.items.length ? "复制全课 " + data.items.length + " 条意见，粘贴到 AI 对话框" : "请先记下意见";
    choose.disabled = send.disabled = !data.items.length;
    // Obsidian dismisses an outside menu between pointerdown and click.
    // A second press on its anchor should only dismiss it. Keyboard clicks stand alone.
    let pressedWhileOpen = false;
    const more = action(commands, "more", "意见选项", event => {
      if (event.detail && pressedWhileOpen) this.menu?.hide();
      else this.openMenu(more);
    }, "ellipsis", true);
    more.addEventListener("pointerdown", () => { pressedWhileOpen = !!this.menu; });
    // A fast reopen can leave focus on the button before the host menu takes Escape.
    more.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing || !this.menu) return;
      event.preventDefault();
      event.stopPropagation();
      this.menu.hide();
    });
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-haspopup", "menu");
    const list = this.list = root.createDiv({ cls: "hs-fb-list", attr: { role: "region", "aria-label": "第 " + page + " 页已记下的意见" } });
    if (items.length) list.tabIndex = 0;
    else list.createDiv({ cls: "hs-fb-empty", text: "还没有修改意见" });

    const form = root.createDiv({ cls: "hs-fb-form" });
    const description = "第 " + page + " 页的修改意见";
    const field = form.createEl("textarea", { cls: "hs-fb-field" });
    field.rows = 1;
    field.spellcheck = false;
    const foot = form.createDiv({ cls: "hs-fb-footer" });
    foot.createSpan({ cls: "hs-fb-page", text: "第 " + page + " 页" });
    const actions = foot.createDiv({ cls: "hs-fb-actions" });
    if (this.jump && page < this.titles.length) action(actions, "next", "记下并翻页", () => submit(true));
    action(actions, "save", "记下意见", () => submit(false)).title = "⌘ / Ctrl + Enter";

    let active: { item: Suggestion; original: string; row: HTMLElement; copy: HTMLElement } | null = null;
    const sync = (): void => {
      const hideActions = !!active || !field.value.trim();
      const noContent = !data.items.length && hideActions && !Object.keys(data.drafts).length;
      if (actions.hidden !== hideActions) actions.hidden = hideActions;
      if (more.disabled !== noContent) more.disabled = noContent;
    };
    const compose = (): void => {
      if (active) {
        if (!field.value.trim()) new Notice("已保留原文。需要删除时请点垃圾桶。");
        active.row.removeClass("is-editing");
        form.removeClass("is-editing");
        active = null;
      }
      field.value = data.drafts[page] ?? "";
      field.placeholder = items.length ? "再写一条意见…" : "这一页想怎么改？";
      field.setAttribute("aria-label", description);
      sync();
    };
    const submit = (advance: boolean): void => {
      if (active || actions.hidden || !root.isConnected || this.page !== page) return;
      if (!recordSuggestion(data, page, this.titles[page - 1] ?? "")) return;
      const saved = this.save();
      this.render(0, true);
      if (saved && advance) this.jump?.(page + 1);
    };
    for (const item of items) {
      const row = list.createDiv({ cls: "hs-fb-row" });
      renderNumber(row, item);
      const name = row.createEl("input", {
        cls: "hs-fb-author", type: "text", attr: { "aria-label": "第 " + page + " 页第 " + item.number + " 条建议人" }
      });
      const refreshName = (): void => {
        name.value = item.author;
        name.title = "建议人 · " + item.author + "，点击修改";
      };
      refreshName();
      name.spellcheck = false;
      name.addEventListener("focus", () => name.select());
      name.addEventListener("input", () => {
        item.author = authorName(name.value);
        this.save();
      });
      name.addEventListener("blur", refreshName);
      name.addEventListener("keydown", e => {
        if (!e.isComposing && e.key === "Enter") { e.preventDefault(); name.blur(); }
      });

      const copy = row.createDiv({ cls: "hs-fb-copy", text: item.text });
      const edit = (): void => {
        active = { item, row, copy, original: item.text };
        row.addClass("is-editing");
        form.addClass("is-editing");
        field.placeholder = "";
        field.setAttribute("aria-label", "修改第 " + item.number + " 条建议");
        field.value = item.text;
        sync();
        field.focus({ preventScroll: true });
        field.setSelectionRange(item.text.length, item.text.length);
        this.reveal(row);
      };
      copy.addEventListener("click", () => { if (this.host.doc.getSelection()?.isCollapsed !== false) edit(); });
      action(row, "edit", "修改意见", edit, "pencil", true);
      action(row, "delete", "删除意见", () => {
        const index = data.items.indexOf(item);
        if (index < 0) return;
        data.items.splice(index, 1);
        this.save();
        this.render(list.scrollTop);
      }, "trash-2", true);
    }
    compose();
    field.addEventListener("input", () => {
      if (active) {
        active.item.text = field.value.trim() ? field.value : active.original;
        active.copy.textContent = active.item.text;
      } else {
        if (field.value.trim()) data.drafts[page] = field.value;
        else delete data.drafts[page];
        sync();
      }
      this.save();
    });
    field.addEventListener("blur", () => { if (active) compose(); });
    field.addEventListener("keydown", e => {
      if (e.isComposing) return;
      const shortcut = (e.metaKey || e.ctrlKey) && e.key === "Enter";
      if (shortcut || (active && e.key === "Escape")) {
        e.preventDefault(); e.stopPropagation();
        if (active) field.blur();
        else submit(false);
      }
    });
    form.addEventListener("click", event => {
      if (!(event.target as Element).closest("button, textarea")) field.focus({ preventScroll: true });
    });
    // A newly created list starts at the top. Setting it on every page turn
    // would flush layout while the rest of the teaching controls are updating.
    if (offset) list.scrollTop = offset;
    if (added && list.lastElementChild) {
      const row = list.lastElementChild as HTMLElement;
      this.reveal(row);
      row.addClass("just-saved");
      field.focus({ preventScroll: true });
    }
  }

  private reveal(row: HTMLElement): void {
    const { offsetTop: start, offsetHeight: height } = row;
    if (height > this.list.clientHeight || start < this.list.scrollTop) this.list.scrollTop = start;
    else if (start + height > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = start + height - this.list.clientHeight;
  }

  private openMenu(anchor: HTMLElement): void {
    if (this.menu) { this.menu.hide(); return; }
    const menu = this.menu = new Menu().setUseNativeMenu(false);
    // Identify just this popup for its stationary entrance, even in a popout window.
    const title = anchor.doc.adoptNode(createFragment());
    title.createSpan({ cls: "hs-fb-menu-label", text: "导出 Markdown" });
    menu.addItem(item => item.setTitle(title).setIcon("download").onClick(() => this.download()));
    menu.addItem(item => item.setTitle("清空全部意见").setIcon("trash-2").onClick(() => {
      if (!this.save(true)) return;
      this.render();
      this.host.querySelector<HTMLTextAreaElement>(".hs-fb-field")?.focus({ preventScroll: true });
    }));
    anchor.setAttribute("aria-expanded", "true");
    menu.onHide(() => { this.menu = null; anchor.setAttribute("aria-expanded", "false"); });
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, anchor.doc);
  }

  private renderMode(parent: HTMLElement): void {
    const group = parent.createDiv({ cls: "hs-fb-modes", attr: { role: "group", "aria-label": "AI 修改方式" } });
    const add = (mode: FeedbackMode, label: string, hint: string): void => {
      const button = action(group, "mode", label, () => {
        if (mode === this.mode) return;
        this.mode = mode;
        // Only update the two switches. Keep text, scroll and dialog selections intact.
        for (const root of [this.host, this.dialog?.contentEl]) {
          root?.querySelectorAll<HTMLButtonElement>(".hs-fb-mode").forEach(option => {
            option.setAttribute("aria-pressed", String(option.value === mode));
          });
        }
      }, "check");
      button.value = mode;
      button.title = hint;
      button.setAttribute("aria-pressed", String(mode === this.mode));
    };
    add("original", "原稿优化", "请 AI 直接在原课件上修改");
    add("new", "创建新版", "请 AI 保留原课件，另做一份新版");
  }

  private download(selection?: Suggestion[]): void {
    if (!this.file || selection?.length === 0) return;
    const data = this.record.data;
    const markdown = feedbackMarkdown(this.file.name, this.titles, selection ?? data.items, {
      mode: this.mode, time: new Date(), drafts: selection ? undefined : data.drafts
    });
    void exportCourseMarkdown(this.plugin, this.file, selection ? "所选修改意见" : "修改意见", markdown);
  }

  private openModal(title: string): Modal {
    this.dialog?.close();
    const modal = this.dialog = new Modal(this.plugin.app);
    modal.setTitle(title);
    modal.modalEl.addClass("html-studio-feedback-modal");
    modal.onClose = () => { this.dialog = null; modal.contentEl.empty(); };
    return modal;
  }

  private async copy(items: Suggestion[], selecting?: Modal): Promise<void> {
    if (!this.file || !items.length) return;
    const file = this.file;
    const text = feedbackMarkdown(file.name, this.titles, items, { mode: this.mode });
    const drafts = selecting ? [] : Object.keys(this.record.data.drafts);
    const omitted = drafts.length ? "。第 " + drafts.slice(0, 5).join("、") + (drafts.length > 5 ? " 等" : "") + " 页的草稿未复制" : "";
    const summary = new Set(items.map(item => item.page)).size + " 页共 " + items.length + " 条意见";
    try {
      await this.host.win.navigator.clipboard.writeText(text);
    } catch {
      if (this.file !== file || (this.dialog ?? undefined) !== selecting) return;
      const modal = this.openModal("手动复制意见");
      modal.contentEl.createEl("p", { text: "未能自动复制，请按 ⌘ C 或 Ctrl + C 复制选中的内容" + omitted + "。" });
      const area = modal.contentEl.createEl("textarea", { cls: "hs-fb-manual", attr: { "aria-label": "待复制的修改意见" } });
      area.readOnly = true;
      area.value = text;
      modal.open();
      area.focus(); area.select();
      return;
    }
    if (this.file !== file) return;
    if (selecting && this.dialog === selecting) selecting.close();
    new Notice("已复制 " + summary + "，可粘贴到 AI 对话框" + omitted + "。");
  }

  private choose(): void {
    const items = this.record.data.items;
    const modal = this.openModal("先改这些");
    const list = modal.contentEl.createDiv({ cls: "hs-fb-list" });
    const choices = new Map<HTMLInputElement, Suggestion>();
    const picked = new Set<Suggestion>();
    for (const [page, rows] of groupedFeedback(items)) {
      const title = this.titles[page - 1] || rows[0]?.title || "未命名";
      const group = list.createEl("section", { cls: "hs-fb-group", attr: { "aria-label": "第 " + page + " 页 · " + title } });
      const heading = group.createEl("h3");
      heading.createSpan({ text: "第 " + page + " 页" });
      heading.createSpan({ text: title });
      for (const item of rows) {
        const row = group.createEl("label", { cls: "hs-fb-option" });
        const check = row.createEl("input", { type: "checkbox" });
        choices.set(check, item);
        renderNumber(row, item);
        row.createSpan({ cls: "hs-fb-by", text: item.author });
        row.createSpan({ cls: "hs-fb-copy", text: item.text });
      }
    }
    const footer = modal.contentEl.createDiv({ cls: "hs-fb-selection" });
    const label = footer.createEl("label");
    const all = label.createEl("input", { type: "checkbox" });
    label.createSpan({ text: "全选" });
    const counter = footer.createSpan({ attr: { "aria-live": "polite" } });
    this.renderMode(footer);
    // Export in page/row order even when the user selects in reverse order.
    const selected = (): Suggestion[] => [...choices.values()].filter(item => picked.has(item));
    const download = action(footer, "export", "导出 Markdown", () => this.download(selected()), "download");
    const copy = action(footer, "clipboard", "复制所选", () => { void this.copy(selected(), modal); });
    const sync = (): void => {
      const size = picked.size;
      all.checked = size === choices.size;
      all.indeterminate = size > 0 && !all.checked;
      counter.textContent = "已选 " + size + " / " + choices.size;
      download.disabled = copy.disabled = size === 0;
    };
    all.addEventListener("change", () => {
      picked.clear();
      for (const [check, item] of choices) {
        check.checked = all.checked;
        if (all.checked) picked.add(item);
      }
      sync();
    });
    list.addEventListener("change", event => {
      const check = event.target as HTMLInputElement;
      const item = choices.get(check);
      if (!item) return;
      if (check.checked) picked.add(item);
      else picked.delete(item);
      sync();
    });
    sync();
    modal.open();
  }
}
