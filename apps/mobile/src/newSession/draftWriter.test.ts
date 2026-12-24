import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { type DraftStore, draftWriter, placeKey } from "./draftWriter.ts";
import type { Target } from "./model.ts";

const DELAY = 20;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

/** Drafts by place. */
const memoryStore = () => {
  const drafts = new Map<string, string>();

  const store: DraftStore = {
    load: (target) => Promise.resolve(drafts.get(placeKey(target)) ?? null),
    save: (target, text) => {
      if (text.trim() === "") drafts.delete(placeKey(target));
      else drafts.set(placeKey(target), text);

      return Promise.resolve();
    },
  };

  const kept = { of: (target: Target) => drafts.get(placeKey(target)), size: () => drafts.size };

  return { kept, store };
};

const polaris: Target = { hostId: "mac/studio 1", workspaceId: "polaris" };

const dcai: Target = { hostId: "attic-rpi", workspaceId: "dcai" };

test("typing waits for a pause, then writes only the latest text", () => {
  const { kept, store } = memoryStore();
  const writer = draftWriter(store, () => undefined, DELAY);

  writer.write(polaris, "Fix the");
  writer.write(polaris, "Fix the relay");
  jest.advanceTimersByTime(DELAY - 1);
  expect(kept.size()).toBe(0);

  jest.advanceTimersByTime(1);

  expect(kept.of(polaris)).toBe("Fix the relay");
});

test("switching place before the pause still keeps the first place's draft", async () => {
  const { kept, store } = memoryStore();
  const saved: Array<Target> = [];
  const writer = draftWriter(store, (target) => saved.push(target), DELAY);

  writer.write(polaris, "Fix the relay reconnect");
  writer.write(dcai, "Retrain");

  expect(kept.of(polaris)).toBe("Fix the relay reconnect");
  expect(kept.of(dcai)).toBeUndefined();

  await writer.flush();

  expect(kept.of(dcai)).toBe("Retrain");
  expect(saved).toEqual([polaris, dcai]);
});

test("after the first send, that place's draft is forgotten and a pending write never lands", async () => {
  const { kept, store } = memoryStore();
  const writer = draftWriter(store, () => undefined, DELAY);

  writer.write(dcai, "Retrain");
  await writer.flush();
  writer.write(polaris, "Fix the");
  await writer.flush();
  expect(kept.of(polaris)).toBe("Fix the");
  writer.write(polaris, "Fix the relay");
  await writer.clear(polaris);
  jest.advanceTimersByTime(DELAY * 3);

  expect(kept.of(polaris)).toBeUndefined();
  expect(kept.of(dcai)).toBe("Retrain");
});
