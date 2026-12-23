import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { LiveClock } from "./clock";
import { LIVE_FRAME_MS } from "./glow";

beforeEach(() => jest.useFakeTimers());

afterEach(() => jest.useRealTimers());

describe("the live field's clock", () => {
  test("steps at 12 fps while a Turn runs, and stops back at the still corner", () => {
    const steps: number[] = [];
    const clock = new LiveClock((step) => steps.push(step));

    clock.set({ active: true });
    jest.advanceTimersByTime(1000);
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    clock.set({ active: false });
    jest.advanceTimersByTime(1000);
    expect(steps.slice(12)).toEqual([0]);
    clock.dispose();
  });

  test.each([
    ["no Turn runs", { active: false }],
    ["it is scrolled out of view", { active: true, inView: false }],
    ["the window is hidden", { active: true, shown: false }],
    ["Reduce Motion is on", { active: true, motion: false }],
  ])("nothing ticks when %s", (_, gates) => {
    const steps: number[] = [];
    const clock = new LiveClock((step) => steps.push(step));

    clock.set(gates);
    jest.advanceTimersByTime(LIVE_FRAME_MS * 3);

    expect(clock.running).toBe(false);
    expect(steps).toEqual([]);
    clock.dispose();
  });
});
