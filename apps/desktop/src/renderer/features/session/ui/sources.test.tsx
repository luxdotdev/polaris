import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { TurnItem } from "@polaris/protocol";
import { standInBridge } from "../../bridge.ts";
import { completedItemView } from "../model/items.ts";
import type { ToolInput, ToolOutput } from "../model/toolCalls/index.ts";
import { groupItems } from "../model/runs.ts";
import { EntryView } from "./entries.tsx";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const I = TurnItem.cases;

const web = (
  id: string,
  name: "WebSearch" | "WebFetch",
  input: ToolInput,
  output: ToolOutput = null
) =>
  completedItemView(
    I.ToolCall.make({
      id,
      name,
      kind: name === "WebSearch" ? "web-search" : "fetch",
      input,
      output,
      status: "completed",
    })
  );

const search = web(
  "s1",
  "WebSearch",
  { query: "bun terminal api" },
  {
    query: "bun terminal api",
    results: [
      "Here are the results",
      {
        tool_use_id: "srv_1",
        content: [{ title: "Bun.Terminal docs", url: "https://bun.sh/docs/api/terminal" }],
      },
    ],
    durationSeconds: 1,
  }
);

const fetches = [
  web("f1", "WebFetch", { url: "https://www.effect.website/docs/schema", prompt: "read" }),
  web("f2", "WebFetch", { url: "https://github.com/oven-sh/bun/issues/1", prompt: "read" }),
];

const message = completedItemView(I.AssistantMessage.make({ id: "m1", text: "Done." }));

test("a Turn's search and fetches gather into one pill where the first was", () => {
  const entries = groupItems([search, message, ...fetches]);

  expect(entries.map((e) => e.kind)).toEqual(["sources", "item"]);
});

test("the pill, the header and the rows agree on the count; a link opens in the browser", () => {
  const opened: Array<unknown> = [];

  standInBridge({
    request: (method, input) => {
      opened.push([method, input]);

      // SAFETY: shell.openExternal is the only method the pill calls; its answer is unread.
      return Promise.resolve({ ok: true, value: null }) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });

  const [entry] = groupItems([search, ...fetches]);

  if (entry === undefined) throw new Error("no entry");

  const { getByTestId } = render(
    <EntryView entry={entry} ctx={{ hue: "claude", onOpenDiff: () => {} }} />
  );

  const pill = getByTestId("sources-pill");

  expect(pill.textContent).toBe("3 sources");
  fireEvent.click(pill);

  const popover = within(document.body).getByTestId("sources-popover");
  const text = popover.textContent ?? "";

  expect(text).toStartWith("Sources3");
  expect(within(popover).getAllByTestId("source-page")).toHaveLength(3);

  for (const shown of [
    "Searched bun terminal api",
    "Bun.Terminal docs",
    "bun.sh/docs/api/terminal",
    "effect.website/docs/schema",
    "github.com/oven-sh/bun/issues/1",
  ])
    expect(text).toContain(shown);

  fireEvent.click(within(popover).getByText("Bun.Terminal docs"));
  expect(opened).toEqual([["shell.openExternal", { url: "https://bun.sh/docs/api/terminal" }]]);
});

/** Says at once that what it watches is on screen; happy-dom's own never reports. */
class ShownObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];

  constructor(private readonly heard: IntersectionObserverCallback) {}

  observe(target: Element) {
    const box = target.getBoundingClientRect();

    const entry: IntersectionObserverEntry = {
      isIntersecting: true,
      intersectionRatio: 1,
      boundingClientRect: box,
      intersectionRect: box,
      rootBounds: null,
      target,
      time: 0,
    };

    this.heard([entry], this);
  }

  unobserve() {}

  disconnect() {}

  takeRecords() {
    return [];
  }
}

test("a favicon takes the stand-in mark's own box; a site without one keeps the mark", async () => {
  const native = globalThis.IntersectionObserver;

  globalThis.IntersectionObserver = ShownObserver;

  const asked: Array<unknown> = [];
  const src = "data:image/png;base64,AAAA";

  standInBridge({
    request: (_method, input) => {
      asked.push(input);
      const known = "host" in input && input.host === "icon.example";

      // SAFETY: favicon.get is the only method the pill calls before a click.
      return Promise.resolve({ ok: true, value: known ? { src, tone: "mixed" } : null }) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });

  try {
    const [entry] = groupItems([
      web("f1", "WebFetch", { url: "https://icon.example/a", prompt: "read" }),
      web("f2", "WebFetch", { url: "https://none.example/a", prompt: "read" }),
      web("f3", "WebFetch", { url: "http://localhost:3000/a", prompt: "read" }),
    ]);

    if (entry === undefined) throw new Error("no entry");

    const { getAllByTestId, container } = render(
      <EntryView entry={entry} ctx={{ hue: "claude", onOpenDiff: () => {} }} />
    );

    const boxes = getAllByTestId("site-icon");
    const before = boxes.map((box) => box.className);

    await waitFor(() => expect(container.querySelector("img")?.getAttribute("src")).toBe(src));

    expect(getAllByTestId("site-icon")).toEqual(boxes);
    expect(boxes.map((box) => box.className)).toEqual(before);
    expect(boxes.map((box) => box.querySelector("img") !== null)).toEqual([true, false, false]);
    expect(asked).toEqual([{ host: "icon.example" }, { host: "none.example" }]);
  } finally {
    globalThis.IntersectionObserver = native;
  }
});
