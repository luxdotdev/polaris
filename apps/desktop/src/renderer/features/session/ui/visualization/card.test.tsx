/** A Visualization's card (12-4): Revised below, Expanded, Stopped and Open this link? together. */
import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LINK_CONFIRM_COOLDOWN_MS } from "@polaris/visualization";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { actAs, CLIENTS } from "../../../../test/client.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { FRAME_BUDGET, frames } from "./budget.ts";
import { type VisualizationScope, VisualizationScopeContext } from "./context.ts";
import { clearCards, sendCard } from "./card.ts";
import { Frame } from "./Frame.tsx";
import { Visualization } from "./index.tsx";
import { drained } from "../../drain.testing.ts";

let ids = 0;

let id = "";

beforeEach(() => {
  ids += 1;
  id = `viz_card_${ids}`;
  // No served URL: the frame falls back to `srcdoc`, as the fixture preview does.
  installFakeBridge().refuse("visualization.serve", { code: "Unknown", message: "no main" });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearCards();
});

const view = () => ({
  phase: "shown" as const,
  id,
  title: "Latency by region",
  html: "<p>chart</p>",
  replaces: null,
});

const scope = (revised: boolean): VisualizationScope => ({
  revised: new Set(revised ? [id] : []),
  where: () => null,
});

const card = (revised: boolean) => (
  <VisualizationScopeContext value={scope(revised)}>
    <Visualization view={view()} hue="codex" />
  </VisualizationScopeContext>
);

const settle = () =>
  act(async () => {
    await drained();
  });

/** A frame's `pv.openLink`, as it posts it. */
const openLink = (frame: HTMLIFrameElement | null | undefined) =>
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: "pv:open-link", url: "https://example.com/report" },
      source: frame?.contentWindow ?? null,
    })
  );

/** The expanded frame asks to open a link. */
const askToOpen = async () => {
  const frame = screen.getByTestId("visualization-expanded").querySelector("iframe");

  await act(async () => {
    openLink(frame);
    await drained();
  });
};

test("revised while expanded, then opened again: the card shows inline, not the full window", async () => {
  const shown = render(card(false));

  fireEvent.click(screen.getByTestId("visualization-expand"));
  expect(screen.queryByTestId("visualization-expanded")).not.toBeNull();
  shown.rerender(card(true));
  expect(screen.queryByTestId("visualization-expanded")).toBeNull();
  fireEvent.click(screen.getByText("Revised below"));
  await settle();

  expect(screen.queryByTestId("visualization-expanded")).toBeNull();
  expect(screen.getByTestId("visualization").dataset.phase).toBe("shown");
});

/** Every observed card is on screen, so the shared budget takes its inline frame live. */
class OnScreen {
  constructor(
    private readonly report: (entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void
  ) {}

  observe() {
    this.report([{ isIntersecting: true }]);
  }

  disconnect() {}
}

const observeAs = (observer: typeof OnScreen | typeof IntersectionObserver) =>
  Object.defineProperty(globalThis, "IntersectionObserver", {
    value: observer,
    configurable: true,
    writable: true,
  });

test("expanded, the inline frame is not live beside the full-window one", async () => {
  const saved = globalThis.IntersectionObserver;

  observeAs(OnScreen);

  try {
    render(card(false));
    await settle();
    expect(screen.getAllByTestId("visualization-frame").map((f) => f.dataset.mode)).toEqual([
      "inline",
    ]);
    fireEvent.click(screen.getByTestId("visualization-expand"));
    await settle();
  } finally {
    observeAs(saved);
  }

  expect(screen.getAllByTestId("visualization-frame").map((f) => f.dataset.mode)).toEqual([
    "expanded",
  ]);
});

test("a link it asked to open before it was revised doesn't stop it asking once opened again", async () => {
  const shown = render(card(false));

  fireEvent.click(screen.getByTestId("visualization-expand"));
  await settle();
  await askToOpen();
  expect(screen.queryByTestId("visualization-link")).not.toBeNull();
  shown.rerender(card(true));
  fireEvent.click(screen.getByText("Revised below"));
  expect(screen.queryByTestId("visualization-link")).toBeNull();
  fireEvent.click(screen.getByTestId("visualization-expand"));
  await settle();
  // Past the cooldown after a closed question; a question never closed would block it for good.
  setSystemTime(new Date(Date.now() + LINK_CONFIRM_COOLDOWN_MS + 1));

  try {
    await askToOpen();
  } finally {
    setSystemTime();
  }

  expect(screen.queryByTestId("visualization-link")).not.toBeNull();
});

/** On screen, so its inline frame is live, for the length of `run`. */
const onScreen = async (run: () => Promise<void>) => {
  const saved = globalThis.IntersectionObserver;

  observeAs(OnScreen);

  try {
    await run();
  } finally {
    observeAs(saved);
  }
};

test("expanded, the inline frame gives up its place in the frame budget", async () => {
  const others = Array.from({ length: FRAME_BUDGET }, (_, n) => `other-${n}`);
  const live = () => others.filter((key) => frames.isLive(key));

  for (const key of others) frames.place(key, "visible");

  try {
    await onScreen(async () => {
      render(card(false));
      await settle();
      // The newest on screen, the card takes the oldest one's place.
      expect(live()).toEqual(others.slice(1));
      fireEvent.click(screen.getByTestId("visualization-expand"));
      await settle();
    });

    expect(live()).toEqual(others);
  } finally {
    for (const key of others) frames.remove(key);
  }
});

test("a frame that loads a second page is stopped, and stays stopped revised and opened again", async () => {
  const shown = render(<p />);

  await onScreen(async () => {
    shown.rerender(card(false));
    // happy-dom loads the document once; another load is a second page.
    await settle();
  });
  fireEvent.load(screen.getByTestId("visualization-frame"));

  const stoppedCard = () => ({
    phase: screen.getByTestId("visualization").dataset.phase,
    note: screen.queryByText("Stopped: it tried to open another page") !== null,
    frame: screen.queryByTestId("visualization-frame"),
    expand: screen.queryByTestId("visualization-expand"),
  });

  const stopped = { phase: "stopped", note: true, frame: null, expand: null };

  expect(stoppedCard()).toEqual(stopped);
  shown.rerender(card(true));
  fireEvent.click(screen.getByText("Revised below"));
  await settle();

  expect(stoppedCard()).toEqual(stopped);
});

test("a link asked for as the card is revised in the same moment never blocks it asking later", async () => {
  render(card(false));
  fireEvent.click(screen.getByTestId("visualization-expand"));
  await settle();
  const frame = screen.getByTestId("visualization-expanded").querySelector("iframe");

  // The card is revised and its frame asks before React draws the revision.
  act(() => {
    sendCard(id, { type: "revise" });
    openLink(frame);
  });
  expect(screen.queryByTestId("visualization-link")).toBeNull();
  fireEvent.click(screen.getByText("Revised below"));
  fireEvent.click(screen.getByTestId("visualization-expand"));
  await settle();
  await askToOpen();

  expect(screen.queryByTestId("visualization-link")).not.toBeNull();
});

test("a card that leaves the screen expanded comes back inline", async () => {
  const shown = render(card(false));

  fireEvent.click(screen.getByTestId("visualization-expand"));
  await settle();
  shown.unmount();
  render(card(false));

  expect(screen.queryByTestId("visualization-expanded")).toBeNull();
});

const frameFor = (html: string) => (
  <Frame
    id={id}
    title="Latency by region"
    html={html}
    mode="inline"
    onOpenLink={() => {}}
    onStopped={stopped}
  />
);

let stops = 0;

const stopped = () => {
  stops += 1;
};

test("a new document in a mounted frame is not a second page; a second load of one is", async () => {
  stops = 0;
  const shown = render(frameFor("<p>one</p>"));

  // happy-dom loads each document it is given, as Chromium does.
  await settle();
  shown.rerender(frameFor("<p>two</p>"));
  await settle();

  expect(stops).toBe(0);
  fireEvent.load(screen.getByTestId("visualization-frame"));
  expect(stops).toBe(1);
});

test.each(CLIENTS)("in the %s, a Visualization draws or says where it draws", async (client) => {
  actAs(client);

  await onScreen(async () => {
    render(card(false));
    await settle();
  });

  const frames = screen.queryAllByTestId("visualization-frame");
  const unavailable = screen.queryByTestId("visualization-unavailable");

  if (client === "Desktop App") {
    expect(frames).toHaveLength(1);
    expect(unavailable).toBeNull();
    expect(screen.queryByTestId("visualization-expand")).not.toBeNull();
  } else {
    // The Web App's CSP leaves a `srcdoc` frame inert, so none is mounted.
    expect(frames).toHaveLength(0);
    expect(unavailable?.textContent).toContain("Visualizations are in the Desktop App");
    expect(screen.queryByTestId("visualization-expand")).toBeNull();
    expect(screen.getByText("Latency by region")).not.toBeNull();
  }
});
