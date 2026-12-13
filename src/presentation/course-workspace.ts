import { Notice, type TFile } from "obsidian";
import type HtmlStudioPlugin from "../main";
import { CourseFeedback } from "./course-feedback";
import { CourseRail } from "./course-rail";
import { courseLayout } from "./course-layout";
import type { LectureContext, PresentationSource } from "./presenter";

const SIZE_KEY = "zj-html-studio:course-size:1";
type Axis = "rail" | "dock";
interface Size { rail: number | null; dock: number | null }

/** Adds only teacher UI around the existing viewer. The frame is never reparented. */
export class CourseWorkspace {
  private readonly tabs: HTMLElement;
  private readonly prep: HTMLButtonElement;
  private readonly teach: HTMLButtonElement;
  private readonly dock: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly rail: CourseRail;
  private readonly feedback: CourseFeedback;
  private readonly held: HTMLElement;
  private readonly heldLabel: HTMLElement;
  private readonly watch: ResizeObserver;
  private readonly divider: HTMLElement;
  private readonly handle: HTMLElement;
  private readonly size: Size = { rail: null, dock: null };
  private width = 0;
  private height = 0;
  private cancelDrag: (() => void) | null = null;
  private open = true;
  private teaching = false;
  private presenting = false;
  private context: LectureContext | null = null;
  private titles: string[] = [];
  private readonly off: () => void;

  constructor(private readonly root: HTMLElement, private readonly plugin: HtmlStudioPlugin,
    private readonly source: PresentationSource, readonly file: TFile, toolbar: HTMLElement,
    private readonly exitTools: () => void, isDaily: () => boolean, closeDaily: () => void) {
    const stored = plugin.app.loadLocalStorage(SIZE_KEY) as Partial<Size> | null;
    for (const key of ["rail", "dock"] as const) {
      if (stored && typeof stored[key] === "number" && Number.isFinite(stored[key])) this.size[key] = stored[key];
    }
    this.tabs = toolbar.createDiv({ cls: "html-studio-view-tabs hs-course-modes", attr: { "aria-label": "课堂模式" } });
    toolbar.prepend(this.tabs);
    this.prep = this.tabs.createEl("button", { cls: "html-studio-tool-button", text: "备课" });
    this.teach = this.tabs.createEl("button", { cls: "html-studio-tool-button", text: "讲课" });
    this.prep.addEventListener("click", () => this.mode(false));
    this.teach.addEventListener("click", () => this.mode(true));
    const jump = (page: number): void => {
      if (this.context?.manual && this.plugin.presenter.source === this.source) this.plugin.presenter.jump(page);
      else if (!this.source.goToPresentationPage(page)) new Notice("请先在课件里翻页，讲稿会跟着切换。");
    };
    this.dock = root.createDiv({ cls: "hs-course-dock" });
    this.handle = this.splitter(this.dock, "dock", "调整意见区高度");
    this.feedback = new CourseFeedback(this.dock.createDiv(), plugin, jump);
    this.panel = root.createDiv({ cls: "hs-course-panel" });
    this.divider = this.splitter(this.panel, "rail", "调整讲稿宽度");
    const host = this.panel.createDiv({ cls: "html-studio-lecture hs-course-rail" });
    this.rail = new CourseRail(host, plugin, file, jump, () => {
      // A linked manuscript can open before a scripted deck mounts its slides.
      if (isDaily() && !this.plugin.presenter.isHeld(this.source)) { closeDaily(); return; }
      this.expand(false);
    });
    this.rail.load();
    this.held = root.createDiv({ cls: "hs-course-held" });
    this.heldLabel = this.held.createSpan({ attr: { role: "status" } });
    const resume = this.held.createEl("button", { cls: "html-studio-tool-button", text: "投到这页" });
    resume.addEventListener("click", () => {
      this.mode(true);
      this.plugin.presenter.resumeProjection(this.source);
    });
    this.held.hidden = true;
    root.addClass("hs-course");
    this.watch = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (this.width === width && this.height === height) return;
      this.width = width;
      this.height = height;
      this.layout();
    });
    this.watch.observe(root);
    this.width = root.clientWidth;
    this.height = root.clientHeight;
    this.layout();
    this.off = this.plugin.presenter.subscribe(() => {
      if (this.context?.manual && this.plugin.presenter.source === this.source) {
        const manual = this.plugin.presenter.lectureContext;
        if (manual) this.update(manual);
      }
    });
  }

  formatBold(): boolean { return this.rail.formatBold(); }
  get live(): boolean { return this.teaching; }
  mode(teaching: boolean, keepRail = false): void {
    if (!teaching) this.plugin.presenter.holdProjection(this.source);
    this.exitTools();
    if (teaching === this.teaching) {
      if (!this.open && !keepRail) this.expand(true);
      return;
    }
    this.teaching = teaching;
    this.refresh();
  }
  expand(open: boolean): void {
    this.open = open;
    this.refresh();
    const button = this.root.querySelector<HTMLElement>(open ? ".hs-rail-fold" : ".hs-lecture-toggle");
    button?.focus({ preventScroll: true });
  }

  update(context: LectureContext): void {
    const { pages } = context.deck;
    const titlesChanged = this.titles.length !== pages.length || pages.some((p, i) => this.titles[i] !== p.title);
    const changed = context.deck.current !== this.context?.deck.current || titlesChanged;
    this.context = context;
    if (titlesChanged) this.titles = pages.map(page => page.title);
    const output = this.plugin.presenter.output;
    const projecting = output?.source === this.source;
    if (projecting && !this.presenting && !this.plugin.presenter.isHeld(this.source)) this.teaching = true;
    if (!projecting && this.presenting) this.rail.resetClock();
    const changedOutput = this.presenting !== projecting;
    this.presenting = projecting;
    const held = projecting && this.plugin.presenter.isHeld(this.source);
    if (this.held.hidden === held) this.held.hidden = !held;
    if (held) {
      const shown = output.acknowledgedPage;
      const label = shown ? "投屏停在第 " + shown + " 页" : "投屏已暂停";
      if (this.heldLabel.textContent !== label) this.heldLabel.setText(label);
    }
    if (changed || changedOutput) this.refresh();
  }

  private refresh(): void {
    const { teaching, open } = this;
    this.root.toggleClass("hs-teaching", teaching);
    this.root.toggleClass("hs-rail-open", open);
    this.dock.inert = teaching;
    this.panel.inert = !open;
    this.tabs.parentElement?.querySelector(".hs-lecture-toggle")?.setAttribute("aria-expanded", String(open));
    this.prep.toggleClass("is-active", !teaching);
    this.teach.toggleClass("is-active", teaching);
    this.prep.setAttribute("aria-pressed", String(!teaching));
    this.teach.setAttribute("aria-pressed", String(teaching));
    this.layout();
    if (!this.context) return;
    if (!teaching) this.feedback.update(this.file, this.context.deck.current, this.titles);
    this.rail.update(this.context, this.titles, teaching);
  }

  private layout(): void {
    const { width, height } = this;
    if (!width || !height) return;
    const box = courseLayout(width, height, this.size.dock, this.size.rail, this.open);
    const style = this.root.style;
    this.root.toggleClass("hs-stack", box.stacked);
    const set = (key: string, value: number): void => {
      const pixels = value + "px";
      if (style.getPropertyValue(key) !== pixels) style.setProperty(key, pixels);
    };
    set("--hs-rail", box.stacked ? width : box.railWidth);
    set("--hs-dock", box.feedback);
    set("--hs-bottom", box.bottom);
    this.setSlider(this.divider, box.railWidth, box.minRail, box.maxRail);
    this.setSlider(this.handle, box.feedback, box.minDock, box.maxDock);
  }

  private setSlider(element: HTMLElement, value: number, min: number, max: number): void {
    if (element.ariaValueNow !== String(value)) element.ariaValueNow = String(value);
    if (element.ariaValueMin !== String(min)) element.ariaValueMin = String(min);
    if (element.ariaValueMax !== String(max)) element.ariaValueMax = String(max);
  }

  private splitter(parent: HTMLElement, key: Axis, label: string): HTMLElement {
    const side = key === "rail";
    const bar = parent.createDiv({ cls: "hs-course-split", attr: {
      role: "separator", tabindex: "0", "aria-label": label, "aria-orientation": side ? "vertical" : "horizontal",
      title: label + "，双击还原"
    } });
    const value = (): number => Number(bar.getAttribute("aria-valuenow"));
    const set = (n: number | null): void => {
      this.size[key] = n;
      this.layout();
      if (n !== null) this.size[key] = value();
    };
    const save = (): void => {
      try {
        const previous = this.plugin.app.loadLocalStorage(SIZE_KEY) as Partial<Size> | null;
        this.plugin.app.saveLocalStorage(SIZE_KEY, { ...previous, [key]: this.size[key] });
      } catch { new Notice("本次尺寸仅在当前窗口有效。"); }
    };
    let dragging: { id: number; start: number; size: number; next: number; win: Window } | null = null;
    let frame = 0;
    const applyPending = (): void => {
      frame = 0;
      if (dragging && dragging.next !== value()) set(dragging.next);
    };
    const finish = (): void => {
      if (!dragging) return;
      if (frame) dragging.win.cancelAnimationFrame(frame);
      applyPending();
      dragging = null;
      this.cancelDrag = null;
      this.root.removeClass("hs-dragging");
      save();
    };
    bar.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !e.isPrimary || this.cancelDrag) return;
      dragging = { id: e.pointerId, start: side ? e.clientX : e.clientY, size: value(), next: value(), win: bar.win };
      this.cancelDrag = finish;
      bar.setPointerCapture(e.pointerId);
      this.root.addClass("hs-dragging");
    });
    const track = (e: PointerEvent): void => {
      if (!dragging || e.pointerId !== dragging.id) return;
      dragging.next = Math.round(dragging.size + dragging.start - (side ? e.clientX : e.clientY));
      // A short drag can release before the browser delivers the last move.
      if (e.type === "pointerup") finish();
      else if (!frame) frame = dragging.win.requestAnimationFrame(applyPending);
    };
    bar.addEventListener("pointermove", track);
    bar.addEventListener("pointerup", track);
    bar.addEventListener("pointercancel", finish);
    bar.addEventListener("lostpointercapture", finish);
    bar.addEventListener("dblclick", () => { set(null); save(); });
    bar.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === "Home") set(null);
      else if (e.key === (side ? "ArrowLeft" : "ArrowUp")) set(value() + 16);
      else if (e.key === (side ? "ArrowRight" : "ArrowDown")) set(value() - 16);
      else return;
      e.preventDefault();
      save();
    });
    return bar;
  }

  destroy(): void {
    this.cancelDrag?.();
    this.off();
    this.watch.disconnect();
    this.feedback.destroy();
    this.rail.unload();
    this.tabs.remove();
    this.held.remove();
    this.dock.remove();
    this.panel.remove();
    this.root.removeClass("hs-course", "hs-teaching", "hs-rail-open", "hs-stack", "hs-dragging");
    for (const key of ["--hs-rail", "--hs-dock", "--hs-bottom"]) this.root.style.removeProperty(key);
  }
}
