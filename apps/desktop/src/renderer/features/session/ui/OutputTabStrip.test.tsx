import "../../../test/dom.testing.ts";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OutputTabStrip, revealScroll } from "./OutputTabStrip.tsx";

const observers: Array<() => void> = [];

/** Elements that scrolled themselves into view; only the strip may scroll. */
const scrolledIntoView: Array<string> = [];

const realRect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect");

const realScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

const RealObserver = globalThis.ResizeObserver;

/** A ResizeObserver the test fires by hand: happy-dom never lays out, so it never resizes. */
class FakeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    observers.push(() => this.callback([], this));
  }
  unobserve() {}
  disconnect() {}
}

/** A 150px strip at x 0 whose tabs are 100px wide, side by side from 0, moved by its scroll. */
function fakeRect(this: Element): DOMRect {
  const strip = this.closest<HTMLElement>('[data-testid="output-tab-strip"]');

  if (strip === this) return new DOMRect(0, 0, 150, 32);
  const at = strip === null ? -1 : [...strip.children].indexOf(this);

  return new DOMRect(at * 100 - (strip?.scrollLeft ?? 0), 0, 100, 32);
}

const restore = (name: string, real: PropertyDescriptor | undefined) => {
  if (real === undefined) Reflect.deleteProperty(Element.prototype, name);
  else Object.defineProperty(Element.prototype, name, real);
};

beforeEach(() => {
  observers.length = 0;
  scrolledIntoView.length = 0;
  Element.prototype.getBoundingClientRect = fakeRect;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledIntoView.push(this.textContent ?? "");
  };

  globalThis.ResizeObserver = FakeObserver;
});

afterEach(() => {
  cleanup();
  restore("getBoundingClientRect", realRect);
  restore("scrollIntoView", realScroll);
  globalThis.ResizeObserver = RealObserver;
});

/** The strip with Changes, Logbook and one Subagent's tab; `active` is the pressed one. */
const Strip = ({ active, subagent }: { readonly active: string; readonly subagent: string }) => (
  <OutputTabStrip active={active}>
    <button type="button" aria-pressed={active === "changes"}>
      Changes
    </button>
    <button type="button" aria-pressed={active === "logbook"}>
      Logbook
    </button>
    <button type="button" aria-pressed={active.startsWith("subagent:")}>
      {subagent}
    </button>
  </OutputTabStrip>
);

describe("revealScroll", () => {
  test.each([
    ["already shown, it stays", { start: 40, end: 100, scroll: 0, view: 150 }, 0],
    [
      "past the end, it scrolls just far enough, clear of the fade",
      { start: 100, end: 200, scroll: 0, view: 150 },
      74,
    ],
    [
      "before the start, it scrolls back, clear of the fade",
      { start: 100, end: 200, scroll: 150, view: 150 },
      76,
    ],
    ["at the very start, never below 0", { start: 0, end: 100, scroll: 50, view: 150 }, 0],
  ])("%s", (_name, span, scroll) => {
    expect(revealScroll(span)).toBe(scroll);
  });
});

describe("Output's tab strip", () => {
  test("scrolls only itself to each newly active tab, a Subagent replacing another included", () => {
    const screen = render(<Strip active="changes" subagent="Explore" />);
    const strip = screen.getByTestId("output-tab-strip");
    const scrolls = [strip.scrollLeft];

    screen.rerender(<Strip active="logbook" subagent="Explore" />);
    scrolls.push(strip.scrollLeft);
    screen.rerender(<Strip active="subagent:1" subagent="Explore" />);
    scrolls.push(strip.scrollLeft);
    strip.scrollLeft = 0;
    screen.rerender(<Strip active="subagent:2" subagent="Plan" />);
    scrolls.push(strip.scrollLeft);

    expect({ scrolls, scrolledIntoView }).toEqual({
      scrolls: [0, 74, 174, 174],
      scrolledIntoView: [],
    });
  });

  test("reveals the active tab again when the pane resizes", () => {
    const screen = render(<Strip active="logbook" subagent="Explore" />);
    const strip = screen.getByTestId("output-tab-strip");

    strip.scrollLeft = 0;

    for (const resized of observers) resized();

    expect(strip.scrollLeft).toBe(74);
  });

  test("scrolls sideways rather than wrapping or squeezing a tab", () => {
    const screen = render(<Strip active="changes" subagent="Explore" />);
    const strip = screen.getByTestId("output-tab-strip");

    expect(
      ["overflow-x-auto", "whitespace-nowrap", "*:shrink-0"].filter(
        (c) => !strip.classList.contains(c)
      )
    ).toEqual([]);
  });
});
