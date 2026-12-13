import { Notice, TFile, type App } from "obsidian";
import type HtmlStudioPlugin from "../main";
import { fingerprint, paragraphs, ScriptDocument, suggestScriptMapping, validMapping, type ScriptMapping } from "./course-script-map";

const KEY = "zj-html-studio:course-scripts:1";
const KEYS = KEY + ":index";
const MAX_BYTES = 512 * 1024;
const CONFLICT = "原稿在别处有改动，已停止回写。请从讲稿菜单导出副本后核对。";

interface Pairing {
  path: string;
  hash: string;
  map: ScriptMapping;
  pending?: string;
  // Only present with a draft. The draft and the file have different offsets.
  savedMap?: ScriptMapping;
}

interface RecordData {
  linked: string;
  prep: boolean;
  live: boolean;
  remarks: Record<string, string>;
  sources: Pairing[];
}

interface Manuscript {
  file: TFile;
  base: string;
  savedMap: ScriptMapping | undefined;
  document: ScriptDocument;
}

function key(path: string): string { return KEY + ":" + path; }

function parse(value: unknown): RecordData {
  if (value == null) return { linked: "", prep: false, live: false, remarks: {}, sources: [] };
  const v = value as Partial<RecordData>;
  if (typeof v.linked !== "string" || typeof v.prep !== "boolean" || typeof v.live !== "boolean"
    || !Array.isArray(v.sources) || !v.sources.every((s: Pairing) =>
      typeof s?.path === "string" && typeof s.hash === "string" && Array.isArray(s.map?.starts)
      && Array.isArray(s.map.skip) && (s.pending === undefined || typeof s.pending === "string")
      && (s.savedMap === undefined || (Array.isArray(s.savedMap?.starts) && Array.isArray(s.savedMap.skip))))
    || !v.remarks || typeof v.remarks !== "object" || Array.isArray(v.remarks)
    || Object.values(v.remarks).some(r => typeof r !== "string")
    || v.linked && !v.sources.some(s => s.path === v.linked)) {
    throw new Error("讲稿配页记录格式有误，已保留原始数据。");
  }
  return v as RecordData;
}

function index(app: App): string[] {
  const paths: unknown = app.loadLocalStorage(KEYS);
  if (paths == null) return [];
  if (!Array.isArray(paths) || !paths.every(path => typeof path === "string")) throw new Error("讲稿关联索引无法读取。");
  return paths;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "讲稿操作失败，请稍后再试。";
}

function checkSize(size: number): void {
  if (size > MAX_BYTES) throw new Error("讲稿超过 512 KB，请先按章节拆分。");
}

function checkType(file: TFile): void {
  if (!/^(?:txt|md)$/i.test(file.extension)) throw new Error("请选择 Markdown 或 TXT 讲稿。");
}

const sessions = new WeakMap<HtmlStudioPlugin, Map<TFile, ScriptStore>>();

/** A single in-memory draft per course, including pop-out windows. Only unsaved
 * edits are journalled, never a permanent second copy of the manuscript. */
export class ScriptStore {
  readonly listeners = new Set<() => void>();
  readonly editing = new Set<() => boolean>();
  manuscript: Manuscript | null = null;
  titles: readonly string[] = [];
  data: RecordData = parse(null);
  error = "";
  backupError = "";
  generation = 0;
  loading = false;
  private revision = "";
  private pendingBackup = false;
  private busy: Promise<void> | null = null;
  private timer: number | null = null;
  private opening = 0;
  private notified = false;

  static get(plugin: HtmlStudioPlugin, file: TFile): ScriptStore {
    let stores = sessions.get(plugin);
    if (!stores) sessions.set(plugin, stores = new Map<TFile, ScriptStore>());
    let store = stores.get(file);
    if (!store) stores.set(file, store = new ScriptStore(plugin, file));
    return store;
  }

  private constructor(private readonly plugin: HtmlStudioPlugin, readonly source: TFile) {
    try {
      const value: unknown = plugin.app.loadLocalStorage(key(source.path));
      this.data = parse(value);
      this.revision = JSON.stringify(value ?? null);
      this.pendingBackup = this.data.sources.some(item => item.pending !== undefined);
    } catch (error) { this.failBackup(error); }
  }

  get dirty(): boolean {
    return !!this.manuscript && fingerprint(this.manuscript.document.raw) !== this.manuscript.base;
  }

  update(titles: readonly string[]): void {
    const previous = this.titles.length;
    if (!titles.length) return;
    this.titles = titles;
    if (!previous && this.data.linked) void this.reload();
  }

  notify(): void { for (const listener of this.listeners) listener(); }

  private failBackup(error: unknown): void {
    this.backupError = "讲稿关联或草稿未能在本机备份，请保留窗口并导出副本。";
    if (!this.notified) {
      console.error("[ZJ HTML Studio] Course manuscript backup failed", error);
      new Notice(this.backupError);
      this.notified = true;
    }
  }

  persist(): boolean {
    try {
      const { app } = this.plugin;
      const path = this.source.path;
      if (JSON.stringify(app.loadLocalStorage(key(path)) ?? null) !== this.revision) {
        throw new Error("Another view changed this course");
      }
      const record = this.manuscript;
      if (record) {
        const current: Pairing = { path: this.data.linked, hash: record.base, map: record.document.mapping };
        if (this.dirty) {
          current.pending = record.document.raw;
          current.savedMap = record.savedMap;
        } else {
          record.savedMap = current.map;
        }
        this.data.sources = [current, ...this.data.sources.filter(item => item.path !== current.path)];
      }
      const keys = index(app);
      if (!keys.includes(path)) app.saveLocalStorage(KEYS, [...keys, path]);
      app.saveLocalStorage(key(path), this.data);
      this.revision = JSON.stringify(this.data);
      this.pendingBackup = this.data.sources.some(item => item.pending !== undefined);
      this.backupError = "";
      this.notified = false;
      return true;
    } catch (error) { this.failBackup(error); return false; }
  }

  async read(file: TFile, options: { discard?: Manuscript; restoring?: boolean } = {}): Promise<Manuscript> {
    checkType(file);
    const vault = this.plugin.app.vault;
    checkSize(file.stat.size);
    const buffer = await vault.readBinary(file);
    checkSize(buffer.byteLength);
    let original: string;
    try { original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer); }
    catch { throw new Error("讲稿需要采用 UTF-8 编码，请另存后再选择。"); }
    const { discard, restoring } = options;
    const stored = this.data.sources.find(item => item.path === file.path);
    const digest = fingerprint(original);
    const draft = !discard && stored?.pending !== undefined ? stored : undefined;
    const raw = draft?.pending ?? original;
    if (vault.getAbstractFileByPath(file.path) !== file) throw new Error("讲稿已移除。");
    // A resumed deck can report a temporary one-page state while loading.
    // Never replace an existing mapping during a background read.
    const count = discard?.document.mapping.starts.length
      ?? (restoring && stored ? stored.map.starts.length : this.titles.length);
    const previous = discard ? discard.savedMap : stored?.map;
    const matches = draft || (discard?.base ?? stored?.hash) === digest;
    const map = matches && previous && validMapping(previous, raw, count)
      ? previous : suggestScriptMapping(paragraphs(raw, this.titles), count);
    if (discard && map !== previous) {
      // Old drafts may lack a snapshot. Never apply draft offsets to the file.
      map.skip = (previous ?? discard.document.mapping).skip.filter(n => Number.isInteger(n) && n > 0 && n <= count);
    }
    return { file, base: draft?.hash ?? digest, savedMap: draft ? draft.savedMap : map, document: new ScriptDocument(raw, map) };
  }

  private install(item: Manuscript): void {
    this.generation++;
    this.manuscript = item;
    this.error = this.dirty ? "已恢复未保存的讲稿，请核对后在菜单中重试保存。" : "";
  }

  async discardAndReload(): Promise<void> {
    const previous = this.manuscript;
    if (!previous || this.busy) return;
    const before = previous.document.raw;
    try {
      const file = this.plugin.app.vault.getAbstractFileByPath(this.data.linked);
      if (!(file instanceof TFile)) throw new Error("找不到原稿，已保留草稿。");
      const candidate = await this.read(file, { discard: previous });
      if (previous !== this.manuscript || previous.document.raw !== before || this.busy) {
        throw new Error("讲稿刚有改动，请重新核对。");
      }
      this.install(candidate);
      this.persist();
      if (candidate.document.mapping !== previous.savedMap) new Notice("已重新匹配讲稿段落，请核对配页。");
      this.notify();
    } catch (error) { new Notice(errorText(error)); }
  }

  async reload(): Promise<void> {
    if (this.busy || this.dirty || !this.data.linked) return;
    const id = ++this.opening;
    this.loading = true;
    try {
      const file = this.plugin.app.vault.getAbstractFileByPath(this.data.linked);
      if (!(file instanceof TFile)) throw new Error("找不到已关联的讲稿，请重新选择。");
      const candidate = await this.read(file, { restoring: true });
      if (id !== this.opening || this.dirty) return;
      if (this.manuscript && candidate.base !== this.manuscript.base && [...this.editing].some(active => active())) {
        this.error = CONFLICT;
        return;
      }
      if (candidate.base !== this.manuscript?.base || this.error) {
        const stored = this.data.sources.find(item => item.path === this.data.linked);
        if (stored && stored.hash !== candidate.base) {
          candidate.document.mapping.skip = stored.map.skip.filter(n => Number.isInteger(n) && n > 0 && n <= candidate.document.mapping.starts.length);
          new Notice("原稿已在别处更新，已重新匹配段落，请核对配页。");
        }
        this.install(candidate);
        this.persist();
      }
    } catch (error) {
      if (id === this.opening && !this.dirty) this.error = errorText(error);
    } finally {
      if (id === this.opening) {
        this.loading = false;
        this.notify();
      }
    }
  }

  link(item: Manuscript | null, live: boolean): void {
    if (this.dirty || this.busy) { new Notice("请先保存当前稿件，再更换讲稿。"); return; }
    if (item && this.plugin.app.vault.getAbstractFileByPath(item.file.path) !== item.file) {
      new Notice("讲稿已移除，请重新选择。");
      return;
    }
    this.opening++;
    this.loading = false;
    this.data.linked = item?.file.path ?? "";
    this.data.prep = !!item;
    this.data.live = !!item && live;
    if (item) this.install(item);
    else { this.generation++; this.manuscript = null; this.error = ""; }
    this.persist();
    this.notify();
  }

  setMapping(map: ScriptMapping): void {
    if (!this.manuscript) return;
    this.manuscript.document = new ScriptDocument(this.manuscript.document.raw, map);
    this.generation++;
    this.persist();
    this.notify();
  }

  change(page: number, text: string, owner?: () => void): void {
    if (!this.manuscript) return;
    this.manuscript.document.change(page, text);
    // Pop-outs share the record. Refresh their view promptly, leaving the active
    // editor in control of its caret and any in-progress IME composition.
    for (const listener of this.listeners) if (listener !== owner) listener();
    const win = this.plugin.app.workspace.containerEl.win;
    if (this.timer !== null) win.clearTimeout(this.timer);
    this.timer = win.setTimeout(() => { void this.flush(); }, 400);
  }

  async flush(retry = false): Promise<void> {
    if (this.timer !== null) this.plugin.app.workspace.containerEl.win.clearTimeout(this.timer);
    this.timer = null;
    if (this.busy) {
      this.persist();
      return this.busy;
    }
    if (!this.manuscript) return;
    if (!this.dirty) {
      if (this.pendingBackup || this.backupError) this.persist();
      return;
    }
    if (retry) this.error = "";
    if (!this.persist() || this.error) { this.notify(); return; }
    this.busy = this.write(this.manuscript);
    try { await this.busy; }
    finally { this.busy = null; this.notify(); }
  }

  private async write(item: Manuscript): Promise<void> {
    const vault = this.plugin.app.vault;
    while (this.dirty && !this.error) {
      const text = item.document.raw;
      const mapping = item.document.mapping;
      const expected = item.base;
      try {
        checkSize(Buffer.byteLength(text, "utf8"));
        if (text.includes("\0") || text.split(/\r\n|\n|\r/, 2001).length > 2000) throw new Error("请将讲稿控制在 2,000 行有效文字以内。");
        const check = (): void => {
          checkType(item.file);
          if (item !== this.manuscript || vault.getAbstractFileByPath(item.file.path) !== item.file
            || vault.getAbstractFileByPath(this.source.path) !== this.source || this.data.linked !== item.file.path) {
            throw new Error("课件或讲稿已移动，请核对后重试。");
          }
        };
        check();
        checkSize(item.file.stat.size);
        await vault.process(item.file, current => {
          check();
          if (fingerprint(current) !== expected && current !== text) throw new Error(CONFLICT);
          return text;
        });
        item.base = fingerprint(text);
        item.savedMap = mapping;
      } catch (error) {
        this.error = errorText(error);
        new Notice(this.error);
      }
      if (!this.persist()) break;
    }
  }

  renamed(data: RecordData, sourceRevision: string): void {
    if (sourceRevision !== this.revision) return;
    this.data.linked = data.linked;
    this.data.sources = data.sources;
    this.revision = JSON.stringify(data);
    this.notify();
  }

  release(): void {
    void this.flush().then(() => {
      if (!this.listeners.size && !this.backupError) sessions.get(this.plugin)?.delete(this.source);
    });
  }
}

export function registerCourseScripts(plugin: HtmlStudioPlugin): void {
  const { app } = plugin;
  const stores = (): ScriptStore[] => Array.from(sessions.get(plugin)?.values() ?? []);
  plugin.registerEvent(app.vault.on("rename", (file, from) => {
    const rename = (path: string): string => path === from || path.startsWith(from + "/") ? file.path + path.slice(from.length) : path;
    try {
      const paths = index(app);
      const updated = paths.map(path => {
        const to = rename(path);
        const value: unknown = app.loadLocalStorage(key(path));
        if (!value) return path;
        const previous = JSON.stringify(value);
        const data = parse(value);
        data.linked = rename(data.linked);
        for (const item of data.sources) item.path = rename(item.path);
        if (path === to && previous === JSON.stringify(data)) return path;
        if (path !== to && app.loadLocalStorage(key(to)) != null) throw new Error("目标已有讲稿设置。");
        app.saveLocalStorage(key(to), data);
        if (path !== to) app.saveLocalStorage(key(path), null);
        for (const store of stores()) if (store.source.path === to) store.renamed(data, previous);
        return to;
      });
      if (updated.some((path, i) => path !== paths[i])) app.saveLocalStorage(KEYS, updated);
    } catch (error) { new Notice("讲稿关联未能随改名保存，请检查关联。"); console.error("[ZJ HTML Studio] Script rename failed", error); }
  }));
  const refresh = (path: string): void => {
    for (const store of stores()) if (store.data.linked === path) void store.reload();
  };
  plugin.registerEvent(app.vault.on("modify", file => refresh(file.path)));
  plugin.registerEvent(app.vault.on("delete", file => refresh(file.path)));
  plugin.registerEvent(app.vault.on("create", file => refresh(file.path)));
  plugin.register(() => { for (const store of stores()) void store.flush(); });
}
