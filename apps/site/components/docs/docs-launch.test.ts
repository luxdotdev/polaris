import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { watchDocsLaunch } from "./docs-launch";

const DELAY_MS = 1500;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

const setup = (focused = true, hidden = false) => {
  const windowEvents = new EventTarget();
  const page = Object.assign(new EventTarget(), { hidden, hasFocus: () => focused });
  let visible = false;

  const stop = watchDocsLaunch({
    windowEvents,
    page,
    fallback: (value) => {
      visible = value;
    },
    delayMs: DELAY_MS,
  });

  return { windowEvents, page, stop, visible: () => visible };
};

const elapsed = () => jest.advanceTimersByTime(DELAY_MS);

test("a page that keeps focus shows a fallback until the next click", () => {
  const h = setup();
  expect(h.visible()).toBe(false);
  elapsed();
  expect(h.visible()).toBe(true);
  h.page.dispatchEvent(new Event("click"));
  expect(h.visible()).toBe(false);
});

test.each(["blur", "visibilitychange"])(
  "%s suppresses fallback even after returning to the page",
  (event) => {
    const h = setup();
    (event === "blur" ? h.windowEvents : h.page).dispatchEvent(new Event(event));
    elapsed();
    expect(h.visible()).toBe(false);
  }
);

test.each([
  [false, false],
  [true, true],
])("focus=%s hidden=%s suppresses fallback", (focus, hidden) => {
  const h = setup(focus, hidden);
  elapsed();
  expect(h.visible()).toBe(false);
  h.stop();
});

test("replacing or unmounting a pending launch cancels its fallback", () => {
  const h = setup();
  h.stop();
  elapsed();
  expect(h.visible()).toBe(false);
});
