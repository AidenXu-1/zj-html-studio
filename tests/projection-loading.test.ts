import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceLeaf } from "obsidian";
import type { Presenter } from "../src/presentation/presenter";
import { ProjectionView } from "../src/presentation/projection-view";

vi.mock("obsidian", () => ({ ItemView: class {}, Notice: class {} }));
vi.mock("electron", () => ({ remote: undefined }));

function fixture() {
  vi.useFakeTimers();
  const failed = vi.fn(), acknowledge = vi.fn(), postMessage = vi.fn();
  const presenter = {
    plugin: {
      app: { workspace: { containerEl: { win: globalThis } } },
      previewServer: { revokeSession: async () => {} }
    },
    projectionFailed: failed, acknowledgeProjection: acknowledge
  } as unknown as Presenter;
  const view = new ProjectionView({} as WorkspaceLeaf, presenter);
  const state = view as unknown as {
    context: unknown; session: unknown; port: unknown;
    loaded: boolean; verified: boolean; acknowledgedPage: number;
    displayStarted: boolean; ready: boolean; checkReady(): void;
  };
  state.context = { deck: { pages: Array.from({ length: 20 }, () => ({})) } };
  state.session = { token: "test", searchChannel: "channel" };
  state.port = { postMessage, close: vi.fn() };
  state.displayStarted = true;
  return { view, state, failed, acknowledge, postMessage };
}

afterEach(() => vi.useRealTimers());

describe("projection initial loading and page-change deadlines", () => {
  it("waits for both the document and verification before timing page acknowledgement", () => {
    const { view, state, failed, acknowledge } = fixture();
    view.syncPage(15);
    vi.advanceTimersByTime(30_000);
    expect(failed).not.toHaveBeenCalled();
    state.loaded = true;
    state.checkReady();
    vi.advanceTimersByTime(10_000);
    expect(failed).not.toHaveBeenCalled();
    state.verified = true;
    state.checkReady();
    vi.advanceTimersByTime(100);
    state.acknowledgedPage = 15;
    state.checkReady();
    vi.advanceTimersByTime(4_000);
    expect(failed).not.toHaveBeenCalled();
    expect(state.ready).toBe(true);
    expect(acknowledge).toHaveBeenCalledWith(view, 15);
    view.stop();
  });

  it("sends one navigation per target during delayed, multi-step transitions", () => {
    const { view, state, postMessage } = fixture();
    state.acknowledgedPage = 1;
    view.syncPage(15);
    for (let i = 2; i < 15; i++) {
      state.acknowledgedPage = i;
      view.syncPage(15);
    }
    expect(postMessage).toHaveBeenCalledTimes(1);
    view.syncPage(8);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 8 }));
    view.stop();
  });

  it("still ends a stalled page change after initial loading has finished", () => {
    const { view, state, failed } = fixture();
    view.syncPage(15);
    state.loaded = true; state.verified = true;
    state.checkReady();
    vi.advanceTimersByTime(3_001);
    expect(failed).toHaveBeenCalledOnce();
    expect(state.ready).toBe(false);
  });
});
