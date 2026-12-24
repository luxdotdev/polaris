import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mount } from "../hookHarness.testing.ts";
import { ConstellationShown, SLOW_LOAD_MS } from "./feed.ts";
import { useSlowLoad } from "./useSlowLoad.ts";

beforeEach(() => void jest.useFakeTimers());

afterEach(() => void jest.useRealTimers());

const LOADING = ConstellationShown.Loading({ line: "" });

interface Props {
  subject: string;
  shown: ConstellationShown;
}

const opened = () => {
  const props: Props = { subject: "mac/c1", shown: LOADING };

  const hook = mount(() => useSlowLoad(props.subject, props.shown));

  return {
    slow: hook.current,
    give: (next: Partial<Props>) => {
      Object.assign(props, next);
      hook.rerender();
    },
    unmount: hook.unmount,
  };
};

test("a first Snapshot that never arrives is said to be late, until something does arrive", () => {
  const { slow, give, unmount } = opened();

  jest.advanceTimersByTime(SLOW_LOAD_MS - 1);
  expect(slow()).toBe(false);
  jest.advanceTimersByTime(1);
  expect(slow()).toBe(true);

  give({ shown: ConstellationShown.Waiting({ line: "vega-studio offline" }) });
  expect(slow()).toBe(false);
  give({ shown: LOADING });
  expect(slow()).toBe(false);
  unmount();
});

test("another constellation's wait starts over", () => {
  const { slow, give, unmount } = opened();

  jest.advanceTimersByTime(SLOW_LOAD_MS);
  give({ subject: "mac/c2" });
  expect(slow()).toBe(false);
  jest.advanceTimersByTime(SLOW_LOAD_MS - 1);
  expect(slow()).toBe(false);
  jest.advanceTimersByTime(1);
  expect(slow()).toBe(true);
  unmount();
});
