import { Component, MarkdownRenderer, Menu, Notice, setIcon, type TFile } from "obsidian";
import type HtmlStudioPlugin from "../main";
import { PageMenu } from "../view/page-menu";
import { LectureEditor } from "./lecture-editor";
import { LECTURE_STYLES, type LectureParagraphStyle } from "./lecture-format";
import type { LectureDraft } from "./lecture-store";
import type { LectureContext } from "./presenter";
import { CourseScript } from "./course-script";
import { elapsedLabel } from "./course-layout";

function tool(parent: HTMLElement, label: string, glyph: string, click: (event: MouseEvent) => void, text = ""): HTMLButtonElement {
  const button = parent.createEl("button", { cls: "hs-rail-tool", attr: { title: label, "aria-label": label } });
  if (glyph) setIcon(button.createSpan(), glyph);
  if (text) button.createSpan({ text });
  button.addEventListener("click", click);
  return button;
}

export class CourseRail extends Component {
  private readonly script: CourseScript;
  private readonly heading: HTMLElement;
  private readonly name: HTMLElement;
  private readonly title: HTMLElement;
  private readonly pair: HTMLButtonElement;
  private readonly count: HTMLElement;
  private readonly previous: HTMLButtonElement;
  private readonly next: HTMLButtonElement;
  private readonly input: HTMLInputElement;
  private readonly dropdown: HTMLButtonElement;
  private readonly menu: PageMenu;
  private readonly remark: HTMLButtonElement;
  private readonly reader: HTMLElement;
  private readonly error: HTMLElement;
  private readonly editorHost: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly paragraph: HTMLButtonElement;
  private readonly bold: HTMLButtonElement;
  private readonly peek: HTMLButtonElement;
  private readonly peekBody: HTMLElement;
  private readonly useScript: HTMLButtonElement;
  private readonly timer: HTMLButtonElement;
  private readonly timerValue: HTMLElement;
  private timerId: number | null = null;
  private runningSince: number | null = null;
  private elapsed = 0;
  private generation = 0;
  private destroyed = false;
  private teaching = false;
  private expanded = false;
  private titles: readonly string[] = [];
  private context: LectureContext | null = null;
  private draft: LectureDraft | null = null;
  private errorDraft: LectureDraft | null = null;
  private editor: LectureEditor | null = null;
  private rendered: Component | null = null;
  private key = "";
  private visibleText = "";
  private notePath: string | null = null;
  private collapsed = false;
  private peekGeneration = 0;
  private peekDraft: LectureDraft | null = null;
  private peekText = "";
  private sizes = [16, 21];
  private queued = false;

  constructor(private readonly host: HTMLElement, private readonly plugin: HtmlStudioPlugin, private readonly file: TFile,
    jump: (page: number) => void, collapse: () => void) {
    super();
    this.script = new CourseScript(plugin, file, () => this.schedule(),
      () => !!this.editor && this.script.original && (this.editor.composing || this.editor.view.hasFocus));
    this.heading = host.createDiv({ cls: "hs-rail-head" });
    this.name = this.heading.createSpan({ cls: "hs-rail-name" });
    this.useScript = tool(this.heading, "设为讲课稿", "", () => this.script.use(), "设为讲课稿");
    this.timer = tool(this.heading, "开始计时", "play", () => this.toggleClock());
    this.timerValue = this.timer.createSpan({ text: "00:00" });
    this.timer.addClass("hs-rail-timer");
    tool(this.heading, "讲稿选项", "ellipsis", e => this.showMenu(e));
    const fold = tool(this.heading, "收起讲稿", "panel-right-close", collapse, "收起讲稿");
    fold.addClass("hs-rail-fold");
    this.error = host.createDiv({ cls: "html-studio-lecture-save-error", attr: { role: "status" } });
    this.error.hidden = true;
    this.reader = host.createDiv({ cls: "html-studio-lecture-body hs-rail-reader" });
    const row = this.reader.createDiv({ cls: "hs-rail-page" });
    this.title = row.createEl("h2", { cls: "html-studio-lecture-slide-title" });
    this.pair = tool(row, "调整讲稿与课件的对应页", "", () => this.script.pair(), "配页");
    this.remark = tool(this.reader, "编辑临场备注", "flag", () => this.script.editRemark());
    this.remark.addClass("hs-rail-remark");
    this.remark.createSpan();
    this.controls = this.reader.createDiv({ cls: "html-studio-lecture-formats" });
    this.paragraph = tool(this.controls, "段落样式", "", () => this.formatMenu(), "正文");
    this.paragraph.addClass("html-studio-lecture-style");
    setIcon(this.paragraph.createSpan({ cls: "html-studio-dropdown-icon" }), "chevron-down");
    this.controls.createSpan({ cls: "html-studio-format-divider" });
    this.bold = tool(this.controls, "加粗", "", () => this.editor?.format("bold"), "加粗");
    this.bold.addClass("html-studio-lecture-bold");
    this.controls.addEventListener("mousedown", e => e.preventDefault());
    this.editorHost = this.reader.createDiv({ cls: "hs-rail-text" });
    this.peek = tool(host, "看下页", "chevron-down", () => {
      this.expanded = !this.expanded;
      this.refreshPeek();
    });
    this.peek.addClass("hs-rail-peek");
    this.peek.createSpan({ text: "看下页" });
    this.peek.createEl("strong");
    this.peekBody = host.createDiv({ cls: "hs-rail-preview" });
    const nav = host.createDiv({ cls: "html-studio-lecture-nav", attr: { "aria-label": "课件页码" } });
    this.previous = tool(nav, "课件上一页", "chevron-left", () => jump(this.page - 1));
    const picker = nav.createDiv({ cls: "html-studio-lecture-picker" });
    this.input = picker.createEl("input", { type: "text", attr: { "aria-label": "跳转到课件页码", inputmode: "numeric", autocomplete: "off" } });
    this.count = picker.createSpan();
    this.menu = new PageMenu(nav, true);
    const open = (): void => this.menu.open(this.dropdown, this.titles.map((title, i) => ({ title, page: i + 1 })), this.page, jump);
    this.dropdown = tool(picker, "选择课件页面", "chevron-down", open);
    this.dropdown.setAttribute("aria-haspopup", "listbox");
    this.next = tool(nav, "课件下一页", "chevron-right", () => jump(this.page + 1));
    this.input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape") { event.stopPropagation(); this.input.value = String(this.page); this.input.blur(); }
      if (event.key === "Enter") { event.preventDefault(); this.input.blur(); }
      if (event.key === "ArrowDown") { event.preventDefault(); open(); }
    });
    this.input.addEventListener("change", () => {
      const page = Number(this.input.value);
      this.input.value = String(this.page);
      if (Number.isSafeInteger(page) && page >= 1 && page <= this.titles.length && page !== this.page) jump(page);
    });
    this.input.addEventListener("focus", () => this.input.select());
  }

  private get page(): number { return this.context?.deck.current ?? 1; }

  private schedule(): void {
    if (this.queued || this.destroyed || this.collapsed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (!this.destroyed && !this.collapsed && this.context) void this.render();
    });
  }

  update(context: LectureContext, titles: readonly string[], teaching: boolean): void {
    // Keep the editor (including its undo stack) but skip intermediate slides
    // while folded. The workspace supplies the latest context on expansion.
    if (this.host.parentElement?.inert) {
      if (!this.collapsed) {
        this.collapsed = true;
        this.generation++;
        this.peekGeneration++;
        this.menu.close();
      }
      return;
    }
    const reopening = this.collapsed;
    this.collapsed = false;
    const changed = this.context === null || context.deck.current !== this.page || this.teaching !== teaching || this.titles !== titles;
    this.context = context;
    this.titles = titles;
    this.teaching = teaching;
    if (changed) {
      this.menu.close();
      this.expanded = false;
      this.input.value = String(this.page);
      this.count.setText("/ " + titles.length);
      this.previous.disabled = this.page === 1;
      this.next.disabled = this.page === titles.length;
      this.title.setText(titles[this.page - 1] || "第 " + this.page + " 页");
      this.timer.hidden = !teaching;
      this.reader.scrollTop = 0;
      this.script.update(this.page, titles, teaching);
    }
    if (changed || reopening) this.schedule();
  }

  override onload(): void {
    // Presentation events also include projection acks and other tabs. Only
    // open a note again if its association, draft or underlying file changed.
    this.registerEvent(this.plugin.app.vault.on("modify", file => {
      if (!this.script.original && file.path === this.notePath) this.schedule();
    }));
    this.register(this.plugin.presenter.subscribe(() => {
      if (this.collapsed || this.script.original) return;
      const path = this.plugin.settings.lectureNotes?.[this.file.path] ?? null;
      const draft = this.draft;
      if (!draft || this.peekDraft && this.peekDraft.text !== this.peekText || path !== this.notePath || draft.text !== this.visibleText
        || draft.error !== (this.errorDraft ? this.error.dataset.message : "")
        || (path && draft.note !== this.plugin.app.vault.getAbstractFileByPath(path))) this.schedule();
    }));
  }

  override onunload(): void {
    this.destroyed = true;
    this.generation++;
    this.peekGeneration++;
    this.resetClock();
    this.menu.destroy();
    this.clearEditor();
    this.script.destroy();
  }

  private clearEditor(): void {
    const previous = this.draft;
    this.editor?.destroy();
    this.editor = null;
    this.draft = null;
    if (previous?.dirty && !previous.error) void this.plugin.presenter.notes.save(previous);
    if (this.rendered) this.removeChild(this.rendered);
    this.rendered = null;
    this.editorHost.empty();
    this.key = "";
  }

  private async render(): Promise<void> {
    if (!this.context || this.destroyed || this.editor?.composing) return;
    const generation = ++this.generation;
    const part = this.script.original ? this.script.part : null;
    const page = this.page;
    const path = this.plugin.settings.lectureNotes?.[this.file.path] ?? null;
    this.notePath = path;
    this.name.setText(this.script.name);
    this.name.title = this.script.original ? this.script.path : path ?? "逐页讲稿";
    this.useScript.hidden = this.teaching || !this.script.canUse;
    this.pair.hidden = !this.script.original || this.teaching;
    this.remark.hidden = !this.script.remark.trim();
    this.remark.lastElementChild?.setText(this.script.remark);
    this.reader.style.setProperty("--hs-script-size", String(this.sizes[this.teaching ? 1 : 0]) + "px");
    this.controls.hidden = this.teaching || this.script.original;
    this.refreshPeek();
    const key = JSON.stringify([this.teaching, page, this.script.original, part?.key]);
    if (this.key !== key) this.clearEditor();
    try {
      const draft = this.script.original ? null : await this.plugin.presenter.notes.open(this.context, this.file, path);
      if (this.destroyed || generation !== this.generation || this.editor?.composing) return;
      const text = draft?.text ?? part?.text ?? "";
      this.showError(draft?.error || this.script.status, draft?.error ? draft : null);
      const source = draft ? draft.note?.path ?? this.file.path : this.script.path;
      if (this.key === key && this.draft === draft && (this.editor || this.teaching && this.visibleText === text)) {
        this.editor?.setPath(source);
        if (!draft || this.visibleText !== text) this.editor?.setText(text);
        this.visibleText = text;
        return;
      }
      this.clearEditor();
      this.key = key;
      this.draft = draft;
      this.visibleText = text;
      if (this.teaching) {
        const target = this.editorHost.createDiv({ cls: "markdown-rendered hs-teaching-copy" });
        if (!text.trim()) { target.setText("本页没有讲稿"); return; }
        this.rendered = this.addChild(new Component());
        await MarkdownRenderer.render(this.plugin.app, text, target, source, this.rendered);
      } else if (draft || part) {
        if (part?.shared) this.editorHost.createDiv({ cls: "hs-rail-shared", text: part.shared });
        this.editor = new LectureEditor(this.editorHost, this.plugin.app, this, source, text, page, value => {
          this.visibleText = value;
          if (draft) this.plugin.presenter.notes.change(draft, value);
          else part?.change(value);
        }, () => this.schedule(), () => {
          if (draft?.dirty && !draft.error) void this.plugin.presenter.notes.save(draft);
        }, () => this.updateFormat(), "这一页，想怎么讲？");
        this.updateFormat();
      } else if (this.script.loading) this.editorHost.setText("正在读取讲稿…");
      else if (!this.script.status) this.editorHost.setText("本页没有对应的讲稿，可点「配页」调整。");
    } catch (error) {
      if (generation !== this.generation || this.destroyed) return;
      this.clearEditor();
      this.showError(error instanceof Error ? error.message : "讲稿暂时无法读取", null);
    }
  }

  private showError(message: string, draft: LectureDraft | null): void {
    if (this.error.dataset.message === message && this.errorDraft === draft) return;
    this.errorDraft = draft;
    this.error.dataset.message = message;
    this.error.hidden = !message;
    this.error.empty();
    if (!message) return;
    this.error.createSpan({ text: message });
    if (draft) {
      tool(this.error, "重试保存", "", () => { void this.plugin.presenter.notes.save(draft); }, "重试保存");
      tool(this.error, "复制草稿", "", () => {
        void this.host.win.navigator.clipboard.writeText(draft.text).then(() => new Notice("草稿已复制"), () => new Notice("复制失败，请选中正文后复制。"));
      }, "复制草稿");
    }
  }

  private refreshPeek(): void {
    const token = ++this.peekGeneration;
    this.peekDraft = null;
    this.peek.hidden = !this.teaching || this.page >= this.titles.length;
    this.peek.setAttribute("aria-expanded", String(this.expanded));
    this.peek.lastElementChild?.setText(this.titles[this.page] || "");
    const opening = this.peekBody.hidden;
    this.peekBody.hidden = this.peek.hidden || !this.expanded;
    if (this.peekBody.hidden || !this.context) return;
    if (opening) {
      this.peekBody.scrollTop = 0;
      this.peekBody.setText("");
    }
    if (this.script.original) {
      this.peekBody.setText(this.script.preview(this.page + 1) || "本页没有讲稿");
      return;
    }
    const context = { deck: { ...this.context.deck, current: this.page + 1 } };
    const path = this.plugin.settings.lectureNotes?.[this.file.path] ?? null;
    void this.plugin.presenter.notes.open(context, this.file, path).then(note => {
      if (token !== this.peekGeneration) return;
      this.peekDraft = note;
      this.peekText = note.text;
      this.peekBody.setText(note.text || "本页没有讲稿");
    }, () => { if (token === this.peekGeneration) this.peekBody.setText("无法读取下一页讲稿"); });
  }

  formatBold(): boolean {
    if (!this.editor?.view.hasFocus || this.editor.composing) return false;
    this.editor.format("bold");
    return true;
  }

  private updateFormat(): void {
    const state = this.editor?.getFormatState();
    if (!state) return;
    const caption = this.paragraph.firstElementChild;
    if (caption && caption.textContent !== LECTURE_STYLES[state.style]) caption.setText(LECTURE_STYLES[state.style]);
    if (this.bold.getAttribute("aria-pressed") !== String(state.bold)) this.bold.setAttribute("aria-pressed", String(state.bold));
    if (this.bold.disabled !== state.disabled) this.bold.disabled = this.paragraph.disabled = state.disabled;
  }

  private formatMenu(): void {
    const editor = this.editor;
    if (!editor) return;
    const menu = new Menu().setUseNativeMenu(false);
    for (const key of Object.keys(LECTURE_STYLES) as LectureParagraphStyle[]) {
      menu.addItem(item => item.setTitle(LECTURE_STYLES[key]).setChecked(editor.getFormatState().style === key).onClick(() => {
        if (this.editor === editor) editor.format(key);
      }));
    }
    const rect = this.paragraph.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, this.host.doc);
  }

  private showMenu(event: MouseEvent): void {
    const menu = new Menu().setUseNativeMenu(false);
    const index = this.teaching ? 1 : 0;
    const resize = (by: number): void => {
      this.sizes[index] = Math.min(32, Math.max(13, this.sizes[index]! + by));
      this.reader.style.setProperty("--hs-script-size", this.sizes[index] + "px");
    };
    menu.addItem(item => item.setTitle("放大字号").setIcon("a-large-small").setDisabled(this.sizes[index]! >= 32).onClick(() => resize(2)));
    menu.addItem(item => item.setTitle("缩小字号").setIcon("minus").setDisabled(this.sizes[index]! <= 13).onClick(() => resize(-2)));
    if (this.teaching) menu.addItem(item => item.setTitle("计时归零").setIcon("timer-reset").onClick(() => this.resetClock()));
    menu.addSeparator();
    this.script.addMenu(menu);
    if (!this.teaching) {
      const presenter = this.plugin.presenter;
      if (!this.script.original) {
        menu.addSeparator();
        menu.addItem(item => item.setTitle("从讲义库恢复逐页稿…").setIcon("notebook-pen").onClick(() => presenter.chooseNote(this.file)));
        if (this.plugin.settings.lectureNotes?.[this.file.path]) {
          if (presenter.source?.file === this.file) menu.addItem(item => item.setTitle("打开逐页讲义笔记").setIcon("file-text").onClick(() => presenter.editNote()));
          menu.addItem(item => item.setTitle("解除逐页讲义关联").setIcon("unlink").onClick(() => presenter.unlinkNote(this.file)));
        }
      }
    }
    menu.showAtMouseEvent(event);
  }

  private toggleClock(): void {
    if (this.runningSince === null) {
      this.runningSince = Date.now();
      this.timerId = this.plugin.app.workspace.containerEl.win.setInterval(() => this.drawTime(), 500);
    } else {
      this.elapsed += Date.now() - this.runningSince;
      this.stopClock();
    }
    this.drawTime();
  }

  private drawTime(): void {
    const running = this.runningSince !== null;
    const label = running ? "暂停计时" : this.elapsed ? "继续计时" : "开始计时";
    if (this.timer.title !== label) {
      this.timer.title = label;
      this.timer.setAttribute("aria-label", label);
      setIcon(this.timer.firstElementChild as HTMLElement, running ? "pause" : "play");
    }
    this.timerValue.setText(elapsedLabel(this.elapsed + (running ? Date.now() - this.runningSince! : 0)));
  }

  private stopClock(): void {
    if (this.timerId !== null) this.plugin.app.workspace.containerEl.win.clearInterval(this.timerId);
    this.timerId = this.runningSince = null;
  }

  resetClock(): void {
    this.stopClock();
    this.elapsed = 0;
    this.drawTime();
  }
}
