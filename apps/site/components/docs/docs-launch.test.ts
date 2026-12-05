import { expect, test } from "bun:test";
import { watchDocsLaunch } from "./docs-launch";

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
    delayMs: 1,
  });

  return { windowEvents, page, stop, visible: () => visible };
};

const elapsed = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a page that keeps focus shows a fallback until the next click", async () => {
  const h = setup();
  expect(h.visible()).toBe(false);
  await elapsed();
  expect(h.visible()).toBe(true);
  h.page.dispatchEvent(new Event("click"));
  expect(h.visible()).toBe(false);
});

test.each(["blur", "visibilitychange"])(
  "%s suppresses fallback even after returning to the page",
  async (event) => {
    const h = setup();
    (event === "blur" ? h.windowEvents : h.page).dispatchEvent(new Event(event));
    await elapsed();
    expect(h.visible()).toBe(false);
  }
);

test.each([
  [false, false],
  [true, true],
])("focus=%s hidden=%s suppresses fallback", async (focus, hidden) => {
  const h = setup(focus, hidden);
  await elapsed();
  expect(h.visible()).toBe(false);
  h.stop();
});

test("replacing or unmounting a pending launch cancels its fallback", async () => {
  const h = setup();
  h.stop();
  await elapsed();
  expect(h.visible()).toBe(false);
});
