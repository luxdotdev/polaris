import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { c1Record } from "../preview/graph.ts";
import { Header } from "./header.tsx";

const LINE_PX = 120;

const CHAR_PX = 7;

const saved = (["scrollWidth", "clientWidth"] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
);

// happy-dom lays nothing out: every line is 120px wide and each character 7px.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return (this.textContent ?? "").length * CHAR_PX;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => LINE_PX,
  });
});

afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
    else Object.defineProperty(HTMLElement.prototype, key, descriptor);
});

afterEach(cleanup);

const LONG = "Move the importer and its rollback plan to the new store";

/** The header in a tab whose Tab key jumps to the next thing that needs you, as the rail's does. */
const mount = (name: string) => {
  const jumps: Array<string> = [];

  render(
    <TooltipProvider>
      <div role="tree" tabIndex={-1} onKeyDown={(e) => jumps.push(e.key)}>
        <Header
          record={c1Record({ name })}
          segments={[]}
          top={null}
          onJump={() => undefined}
          hostKey="fixture"
          statsOpen={false}
          progress={false}
          onStatsOpen={() => undefined}
          ledBy="led by this session"
          onUnarchiveLead={null}
          picker={{ led: [], harness: "claude-code", onPick: () => undefined }}
        />
      </div>
    </TooltipProvider>
  );

  return { jumps, name: screen.getByRole("heading", { level: 2 }) };
};

test("a truncated name and state show whole on keyboard focus (ENG-1286)", () => {
  const { name } = mount(LONG);

  for (const [line, text] of [
    [name, LONG],
    [screen.getByTestId("constellation-state"), "led by this session · running"],
  ] as const) {
    expect(line.tabIndex).toBe(0);
    act(() => line.focus());
    expect(screen.getByRole("tooltip").textContent).toBe(text);
    act(() => line.blur());
    expect(screen.queryByRole("tooltip")).toBeNull();
  }
});

test("Tab leaves a truncated name for the next control instead of jumping in the rail", () => {
  const { jumps, name } = mount(LONG);

  fireEvent.keyDown(name, { key: "Tab" });
  fireEvent.keyDown(name, { key: "ArrowDown" });

  expect(jumps).toEqual(["ArrowDown"]);
});

test("a name that fits is no tab stop", () => {
  expect(mount("Importer").name.hasAttribute("tabindex")).toBe(false);
});
