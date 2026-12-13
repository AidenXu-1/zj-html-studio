import { describe, expect, it, vi } from "vitest";
import type HtmlStudioPlugin from "../src/main";
import type { WorkspaceLeaf } from "obsidian";
import { Presenter, type PresentationContext, type PresentationSource, type ProjectionRecord } from "../src/presentation/presenter";
import type { ProjectionView } from "../src/presentation/projection-view";
import { parseDeckState } from "../src/presentation/deck-state";
import { PictureProjection } from "../src/presentation/picture-projection";

vi.mock("obsidian", () => ({
  Component: class {}, FuzzySuggestModal: class {}, TFile: class {}, TFolder: class {},
  Notice: class {}, normalizePath: (path: string) => path
}));
vi.mock("../src/presentation/lecture-view", () => ({ LECTURE_VIEW_TYPE: "lecture", LectureView: class {} }));
vi.mock("../src/presentation/projection-view", () => ({ PROJECTION_VIEW_TYPE: "projection", ProjectionView: class {} }));

function fixture() {
  const sidebar = vi.fn(), popout = vi.fn();
  const plugin = {
    manifest: { id: "zj-html-studio" }, settings: { lectureNotes: {} },
    app: { vault: { configDir: ".test-config", adapter: { exists: async () => false }, getAbstractFileByPath: () => null },
      workspace: { ensureSideLeaf: sidebar, openPopoutLeaf: popout } }
  } as unknown as HtmlStudioPlugin;
  const presenter = new Presenter(plugin);
  const context = (page: number): PresentationContext => ({
    filePath: "course.html", fileName: "course.html", scopeRelativePath: "", mode: "interactive", picture: false,
    documentRevision: "one", sessionId: "first",
    deck: { current: page, pages: [1, 2, 3, 4].map(n => ({ hash: "#p" + n, title: "P" + n })) }
  });
  const view = { setHeld: vi.fn(), syncPage: vi.fn(), stop: vi.fn(), loadPresentation: vi.fn() };
  let current = context(2);
  const openClassroom = vi.fn(() => true);
  const source = {
    file: { path: current.filePath },
    leaf: { view: { containerEl: { win: { closed: true } } } },
    openClassroom,
    getPresentationContext: () => current,
    capturePresentationContext: async () => current,
    getLectureContext: () => current,
    updatePresentationControls: () => {}
  } as unknown as PresentationSource;
  presenter.registerSource(source);
  const project = (picture = false): ProjectionRecord => {
    const record: ProjectionRecord = {
      id: "show", source, leaf: { detach: vi.fn() } as unknown as WorkspaceLeaf,
      context: { ...current, picture }, view: view as unknown as ProjectionView, ready: true, acknowledgedPage: 2
    };
    (presenter as unknown as { projection: ProjectionRecord }).projection = record;
    return record;
  };
  const move = (page: number, sessionId = "first"): void => {
    current = { ...context(page), sessionId };
    presenter.sourceChanged(source);
  };
  return { plugin, presenter, source, project, view, move, sidebar, popout, openClassroom };
}

describe("teacher-only preparation", () => {
  it.each([false, true])("holds the last audience page and sends only the final selection (picture %s)", picture => {
    const { presenter, project, view, move, source } = fixture();
    const projection = project(picture);
    presenter.holdProjection(source);
    presenter.holdProjection(source);
    move(3);
    move(4);
    expect(presenter.isHeld(source)).toBe(true);
    expect(projection.context.deck.current).toBe(2);
    expect(view.syncPage).not.toHaveBeenCalled();
    expect(view.setHeld.mock.calls).toEqual([[true]]);
    presenter.resumeProjection(source);
    expect(projection.context.picture).toBe(picture);
    expect(view.syncPage.mock.calls).toEqual([[4]]);
    expect(view.setHeld.mock.calls).toEqual([[true], [false]]);
    expect(projection.context.deck.current).toBe(4);
    expect(presenter.isHeld(source)).toBe(false);
    presenter.stopProjection();
    expect(presenter.output).toBeNull();
    expect(source.getPresentationContext()?.deck.current).toBe(4);
  });

  it("cannot unfreeze another source or keep displaying a replaced document", () => {
    const { presenter, project, view, move, source } = fixture();
    project();
    presenter.holdProjection(source);
    presenter.resumeProjection(fixture().source);
    expect(presenter.isHeld(source)).toBe(true);
    move(3, "new-session");
    expect(view.stop).toHaveBeenCalledOnce();
    expect(view.loadPresentation).not.toHaveBeenCalled();
    expect(presenter.output).toBeNull();
  });

  it("does not open a private page when the teacher starts preparation during startup", async () => {
    const { presenter, source, popout } = fixture();
    const opening = presenter.startProjection(source);
    presenter.holdProjection(source);
    await opening;
    expect(popout).not.toHaveBeenCalled();
    expect(presenter.isHeld(source)).toBe(false);
  });

  it("reuses the integrated lecture panel for associated notes and manual opening", async () => {
    const { presenter, sidebar, plugin, move, openClassroom } = fixture();
    plugin.settings.lectureNotes = { "course.html": "notes.md" };
    move(3);
    await presenter.showNotes();
    expect(openClassroom).toHaveBeenCalledTimes(2);
    expect(sidebar).not.toHaveBeenCalled();
  });

  it("strips extra data and ignores invalid playback or fragment fields without discarding the page", () => {
    const pages = [1, 2].map(n => ({hash: "#@zj/reveal/" + n, title: "P" + n}));
    const deck = { current: 2, adapter: "reveal", canNavigate: true, pages };
    const video = { time: 4, rate: 1, playing: false };
    expect(parseDeckState({ ...deck, fragment: 2, videos: [{ ...video, src: "ignored", html: "ignored" }] }))
      .toEqual({ ...deck, fragment: 2, videos: [video] });
    for (const videos of [[{...video, rate: NaN}], [{...video, time: -1}], [null], Array.from({ length: 9 }, () => video)]) {
      expect(parseDeckState({ ...deck, fragment: -5, videos })).toEqual(deck);
    }
  });

  it("drops the in-flight frame on hold, even if resumed before capture resolves", async () => {
    vi.stubGlobal("MutationObserver", class {observe(){} disconnect(){}});
    vi.stubGlobal("NodeFilter", {SHOW_ELEMENT: 1});
    try {
      const jpeg = vi.fn(), image = {isEmpty: () => false, getSize: () => ({width: 640, height: 480}), toJPEG: jpeg, resize: () => image};
      let resolve!: (value: typeof image) => void;
      const capturePage = vi.fn(() => new Promise<typeof image>(done => {resolve = done;}));
      const registry = {fromId: () => ({webContents: {capturePage, getZoomFactor: () => 1, isDestroyed: () => false}})};
      const win = {innerWidth: 640, innerHeight: 480, clearTimeout: vi.fn(), setTimeout: vi.fn(), electronWindow: {id: 1}};
      const doc = {defaultView: win, visibilityState: "visible", body: {}, createTreeWalker: () => ({nextNode: () => false})};
      const frame = {ownerDocument: doc, isConnected: true, checkVisibility: () => true,
        getBoundingClientRect: () => ({left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480})} as unknown as HTMLIFrameElement;
      const container = {createEl: () => ({removeAttribute: vi.fn(), remove: vi.fn()})} as unknown as HTMLElement;
      const presented = vi.fn();
      const picture = new PictureProjection(frame, container, () => true, presented, vi.fn(), registry);
      picture.start();
      picture.setHeld(true);
      picture.setHeld(false);
      resolve(image);
      await Promise.resolve();
      expect(capturePage).toHaveBeenCalledOnce();
      expect(jpeg).not.toHaveBeenCalled();
      expect(presented).not.toHaveBeenCalled();
      expect(win.setTimeout).toHaveBeenCalledOnce();
      picture.stop();
    } finally { vi.unstubAllGlobals(); }
  });
});
