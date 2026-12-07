import "../../../test/dom.testing.ts";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { OutputTabStrip } from "./OutputTabStrip.tsx";

const revealed: Array<string> = [];

const observers: Array<() => void> = [];

const realScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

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

beforeEach(() => {
  revealed.length = 0;
  observers.length = 0;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    revealed.push(this.textContent ?? "");
  };

  globalThis.ResizeObserver = FakeObserver;
});

afterEach(() => {
  cleanup();

  if (realScroll === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", realScroll);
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

describe("Output's tab strip", () => {
  test("reveals each newly active tab, a Subagent replacing another included", () => {
    const screen = render(<Strip active="changes" subagent="Explore" />);

    screen.rerender(<Strip active="logbook" subagent="Explore" />);
    screen.rerender(<Strip active="subagent:1" subagent="Explore" />);
    screen.rerender(<Strip active="subagent:2" subagent="Plan" />);

    expect(revealed).toEqual(["Changes", "Logbook", "Explore", "Plan"]);
  });

  test("reveals the active tab again when the pane resizes", () => {
    render(<Strip active="logbook" subagent="Explore" />);
    revealed.length = 0;

    for (const resized of observers) resized();

    expect(revealed).toEqual(["Logbook"]);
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
