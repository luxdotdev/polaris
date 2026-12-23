import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { FileEntry } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { type AppState, initialState } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { acquireWatch, counts, filesTick, retryDelay, SETTLE_MS } from "./watch.ts";

describe("files.watch filter", () => {
  test("work tree edits count", () => {
    expect(counts("/repo/src/main.ts")).toBe(true);
    expect(counts("/repo/.gitignore")).toBe(true);
  });

  test("git's own writes don't, except HEAD's reflog", () => {
    expect(counts("/repo/.git/index")).toBe(false);
    expect(counts("/repo/.git/objects/ab/cdef")).toBe(false);
    expect(counts("/repo/.git/logs/HEAD")).toBe(true);
  });
});

test("a failed watch retries with backoff, capped", () => {
  expect([0, 1, 2, 4, 6, 10].map(retryDelay)).toEqual([500, 1000, 2000, 8000, 30_000, 30_000]);
});

const folder = FileEntry.make({
  name: "repo",
  path: "/repo",
  kind: "directory",
  size: 0,
  modifiedAt: "2026-12-23T00:00:00Z",
});

describe("the tick", () => {
  let bridge: FakeBridge;
  const releases: Array<() => void> = [];
  const app = createStore<AppState>(() => initialState);

  beforeEach(() => {
    jest.useFakeTimers();
    bridge = installFakeBridge();
  });

  afterEach(() => {
    for (const release of releases.splice(0)) release();
    // A watch let go of lingers a moment before it closes.
    jest.runAllTimers();
    jest.useRealTimers();
    standInBridge(null);
  });

  test("a refused file watch does not restart either feed", () => {
    releases.push(acquireWatch(app, "refused", "/repo", 1, true));
    bridge.feeds("files.watch")[0]?.listener.end?.({ code: "NotGranted", message: "refused" });
    jest.runOnlyPendingTimers();
    expect(bridge.feeds("files.watch")).toHaveLength(1);
    expect(bridge.feeds("git.watch")).toHaveLength(1);
  });

  test("a burst of git state changes (a git add in a terminal) bumps it once", () => {
    releases.push(acquireWatch(app, "host", "/repo", 1, true));
    const before = filesTick("host", "/repo");
    const feed = bridge.feeds("git.watch").find((f) => f.input.cwd === "/repo");

    feed?.listener.items([null]);
    feed?.listener.items([null, null]);
    jest.advanceTimersByTime(SETTLE_MS - 1);
    expect(filesTick("host", "/repo")).toBe(before);
    jest.advanceTimersByTime(1);
    expect(filesTick("host", "/repo")).toBe(before + 1);
    jest.advanceTimersByTime(SETTLE_MS * 2);
    expect(filesTick("host", "/repo")).toBe(before + 1);
  });

  test("a deleted folder is checked, not reopened or refetched, until it is back", async () => {
    bridge.refuse("files.stat", { code: "ENOENT", message: "gone" });
    releases.push(acquireWatch(app, "gone", "/repo", 1, true));
    const before = filesTick("gone", "/repo");
    bridge.feeds("files.watch")[0]?.listener.end?.({ code: "ENOENT", message: "gone" });

    const wait = async (attempt: number) => {
      jest.advanceTimersByTime(retryDelay(attempt));

      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    await wait(0);
    await wait(1);
    expect(bridge.sent("files.stat")).toHaveLength(2);
    expect(bridge.feeds("files.watch")).toHaveLength(1);
    expect(bridge.feeds("git.watch")).toHaveLength(1);
    expect(filesTick("gone", "/repo")).toBe(before);

    bridge.answerOk("files.stat", folder);
    await wait(2);
    expect(bridge.feeds("files.watch")).toHaveLength(2);
    expect(bridge.feeds("git.watch")).toHaveLength(2);
    expect(filesTick("gone", "/repo")).toBe(before + 1);
  });

  test("a check answered after the watch was let go of reopens nothing", async () => {
    const answered = Promise.withResolvers<{ ok: true; value: FileEntry }>();
    bridge.answer("files.stat", () => answered.promise);
    const release = acquireWatch(app, "left", "/repo", 1, true);
    bridge.feeds("files.watch")[0]?.listener.end?.({ code: "ENOENT", message: "gone" });
    jest.advanceTimersByTime(retryDelay(0));
    release();
    jest.runAllTimers();
    answered.resolve({ ok: true, value: folder });

    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(bridge.feeds("files.watch")).toHaveLength(1);
  });

  test("a Host without git.watch opens only the files feed", () => {
    releases.push(acquireWatch(app, "old-host", "/repo", 1, false));

    expect(bridge.feeds("files.watch").map((f) => f.input.hostKey)).toEqual(["old-host"]);
    expect(bridge.feeds("git.watch")).toEqual([]);
  });
});
