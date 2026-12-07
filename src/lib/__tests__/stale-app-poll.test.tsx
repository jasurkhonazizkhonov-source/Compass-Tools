// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

// The class Next.js really throws in the browser for an unknown Server Action. Importing it here (not a copy) makes an upgrade that renames it fail this test.
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

const warning = vi.fn();
vi.mock("sonner", () => ({ toast: { warning: (...a: unknown[]) => warning(...a) } }));

import { useSharedPoll } from "../use-shared-poll";
import { APP_UPDATED_TOAST_ID, isAppStale, isStaleDeploymentError, resetStaleAppForTests } from "../stale-app";

// After a deployment, a tab that was already open calls Server Action ids the new server does not have. It must stop polling at the first such answer, tell the
// person to reload, and release the shared-poll lock so an up-to-date tab can lead; any other failure must keep being retried as before.

let visibility: "visible" | "hidden" = "visible";
const gone = () => new UnrecognizedActionError('Server Action "00abc" was not found on the server.');
const poll = (key: string, fetcher: () => Promise<unknown>) => renderHook(() => useSharedPoll({ key, enabled: true, fetcher, visibleIntervalMs: 1_000, hiddenIntervalMs: 5_000 }));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  resetStaleAppForTests();
  warning.mockClear();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator as object, "locks");
});

describe("recognising a tab that is older than the server", () => {
  it("matches the error Next.js throws, and nothing else", () => {
    expect(isStaleDeploymentError(gone())).toBe(true);
    for (const other of [new Error("Failed to fetch"), new TypeError("x"), "Server Action was not found", null, undefined, { name: "UnrecognizedActionError" }]) expect(isStaleDeploymentError(other)).toBe(false);
  });
});

describe("without Web Locks (each tab polls for itself)", () => {
  it("stops at the first unknown-action answer and shows one persistent reload notice", async () => {
    const fetcher = vi.fn(async () => {
      throw gone();
    });
    const view = poll("a", fetcher);
    await advance(60_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isAppStale()).toBe(true);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][1]).toMatchObject({ id: APP_UPDATED_TOAST_ID, duration: Number.POSITIVE_INFINITY, action: { label: "Reload" } });
    view.unmount();
  });

  it("every other poller of the same tab stops too, without calling the server again", async () => {
    const other = vi.fn(async () => "ok");
    const first = poll("other", other);
    await advance(10);
    expect(other).toHaveBeenCalledTimes(1);
    const second = poll("gone", async () => {
      throw gone();
    });
    await advance(60_000);
    expect(other).toHaveBeenCalledTimes(1);
    first.unmount();
    second.unmount();
  });

  it("shows the notice again when the person returns to the tab, still without calling the server", async () => {
    const fetcher = vi.fn(async () => {
      throw gone();
    });
    const view = poll("b", fetcher);
    await advance(10);
    visibility = "hidden";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    visibility = "visible";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await advance(10_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("an ordinary failure is retried on the next tick, as before, with no notice", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const view = poll("c", fetcher);
    await advance(3_500);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(warning).not.toHaveBeenCalled();
    expect(isAppStale()).toBe(false);
    view.unmount();
  });
});

describe("with Web Locks (one leading tab)", () => {
  it("the out-of-date leader gives the lock back, so another tab can lead", async () => {
    let held = 0;
    let released = 0;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, callback: () => Promise<void>) => {
          held += 1;
          await callback();
          released += 1;
        },
      },
    });
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        onmessage = null;
        postMessage() {}
        close() {}
      },
    );
    const fetcher = vi.fn(async () => {
      throw gone();
    });
    const view = poll("d", fetcher);
    await advance(60_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect([held, released]).toEqual([1, 1]);
    visibility = "hidden";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    visibility = "visible";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await advance(10);
    expect(held, "it never asks for leadership again").toBe(1);
    view.unmount();
    vi.unstubAllGlobals();
  });
});
