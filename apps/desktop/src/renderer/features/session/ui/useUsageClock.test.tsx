import "../../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, jest, test } from "bun:test";
import type { UsageLowInput } from "../model/usageLow.ts";
import { useUsageClock } from "./useUsageLow.ts";

type Limit = UsageLowInput["limits"][number];

const START = Date.parse("2026-12-07T10:00:00.000Z");

const MINUTE = 60_000;

const low = (resetsAt: string): Limit => ({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent: 95,
  status: "ok",
  resetsAt,
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "max",
  weeklyPerSession: null,
});

const view = (limits: ReadonlyArray<Limit>) => ({
  limits,
  plans: [],
  hostKey: "studio",
  harness: "claude",
  model: "opus",
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe("the usage clock", () => {
  test("stops once every low window has reset, and restarts on a fresh reading", () => {
    jest.useFakeTimers({ now: START });
    const expiring = [low(new Date(START + 2 * MINUTE).toISOString())];

    const { result, rerender } = renderHook((limits) => useUsageClock(view(limits)), {
      initialProps: expiring,
    });

    expect(jest.getTimerCount()).toBeGreaterThan(0);
    act(() => {
      jest.advanceTimersByTime(3 * MINUTE);
    });
    expect(result.current).toBeGreaterThanOrEqual(START + 2 * MINUTE);
    expect(jest.getTimerCount()).toBe(0);

    act(() => {
      jest.advanceTimersByTime(10 * MINUTE);
    });
    rerender([low(new Date(START + 5 * 60 * MINUTE).toISOString())]);
    // Current as soon as it restarts, with no timer to wait for, then every minute.
    expect(result.current - START).toBe(13 * MINUTE);
    act(() => {
      jest.advanceTimersByTime(MINUTE);
    });
    expect(result.current - START).toBe(14 * MINUTE);
  });
});
