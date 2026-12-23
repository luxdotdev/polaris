/**
 * The work a streamed answer costs per chunk (ENG-971): HTML parsed, counted rather than timed.
 */
import "../../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { EditorPlaceProvider } from "../../../editor-links/index.ts";
import Streamed from "./Streamed.tsx";

const Providers = ({ children }: { readonly children: ReactNode }) => {
  const store = createStore<AppState>(() => initialState);

  const connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  return (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <EditorPlaceProvider value={{ hostKey: "host", root: "/code/repo", windows: false }}>
        <TooltipProvider>{children}</TooltipProvider>
      </EditorPlaceProvider>
    </AppProvider>
  );
};

const SECTIONS = 12;

const CHUNK = 24;

const SECTION = (n: number) =>
  [
    `## Part ${n}`,
    "",
    `The engine folds events in \`apps/daemon/src/engine/session.ts:${40 + n}\`, then **commits** them`,
    "to the store; a *slow* reader never blocks a writer, and each Turn ends with a checkpoint.",
    "",
    "- first, the command is decided",
    "- then it is committed and acknowledged",
    "- finally the stream fans out to every Client",
    "",
    "| Step | Time | Note |",
    "| --- | ---: | --- |",
    `| decide | ${n}.2 ms | pure |`,
    `| commit | ${n}.9 ms | one write |`,
    "",
    "```ts",
    `export const fold${n} = (events: ReadonlyArray<Event>) =>`,
    "  events.reduce((state, event) => decide(state, event), initial);",
    "```",
    "",
    `The cost grows as $O(n \\log n)$, and $$\\sum_{k=1}^{${n}} k = \\frac{${n}(${n}+1)}{2}$$`,
    "",
  ].join("\n");

const LONG_ANSWER = Array.from({ length: SECTIONS }, (_, n) => SECTION(n + 1)).join("\n");

afterEach(cleanup);

const answer = (text: string, live: boolean) => (
  <Providers>
    <Streamed text={text} live={live} />
  </Providers>
);

/** The HTML each template parses while `run` runs: every block split or rendered goes through one. */
const parsedDuring = (run: () => void): ReadonlyArray<string> => {
  const proto = HTMLTemplateElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "innerHTML");

  if (original?.set === undefined) throw new Error("no innerHTML setter to count");

  const parsed: Array<string> = [];

  Object.defineProperty(proto, "innerHTML", {
    ...original,
    set(this: HTMLTemplateElement, html: string) {
      parsed.push(html);
      original.set?.call(this, html);
    },
  });

  try {
    run();
  } finally {
    Object.defineProperty(proto, "innerHTML", original);
  }

  return parsed;
};

const charsOf = (parsed: ReadonlyArray<string>) =>
  parsed.reduce((total, html) => total + html.length, 0);

test("a long streamed answer does the same work per chunk however long it already is", async () => {
  // Drawn whole first: the highlighter has loaded, so its lines count too.
  const whole = render(answer(LONG_ANSWER, false));

  await waitFor(() => expect(whole.container.querySelector("pre .line")).not.toBeNull(), {
    timeout: 10_000,
  });

  cleanup();

  const atOnce = charsOf(parsedDuring(() => render(answer(LONG_ANSWER, false))));
  cleanup();

  const view = render(answer("", true));
  const perChunk: Array<number> = [];

  for (let end = CHUNK; end < LONG_ANSWER.length; end += CHUNK)
    perChunk.push(
      charsOf(parsedDuring(() => act(() => view.rerender(answer(LONG_ANSWER.slice(0, end), true)))))
    );

  // Every chunk is parsed, and none costs more than one section of the answer drawn at once.
  expect(Math.min(...perChunk)).toBeGreaterThan(0);
  expect(Math.max(...perChunk)).toBeLessThan(atOnce / SECTIONS);

  // Settling splits the whole answer once more, but renders only its open end again.
  const settled = parsedDuring(() => act(() => view.rerender(answer(LONG_ANSWER, false))));

  expect(settled.length).toBeLessThanOrEqual(5);
  expect(view.container.querySelectorAll("h2")).toHaveLength(SECTIONS);
}, 60_000);
