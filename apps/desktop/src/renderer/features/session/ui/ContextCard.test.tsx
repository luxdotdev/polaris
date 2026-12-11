import "../../../test/dom.testing.ts";
import { ContextUsage, SessionId } from "@polaris/protocol";
import { walkMachine } from "@polaris/view-state/testing";
import type { UsageQueryView } from "../../../../shared/api.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { ContextReadout } from "./ContextCard.tsx";
import { contextOpenMachine } from "./contextOpen.ts";

const HOST = "context-host";

const focusDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus");

/** The test ids of elements code moved focus to; happy-dom doesn't focus the card's portal. */
let focused: Array<string | null> = [];

beforeEach(() => {
  focused = [];
  Object.defineProperty(HTMLElement.prototype, "focus", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      focused.push(this.getAttribute("data-testid"));
    },
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);

  if (focusDescriptor !== undefined)
    Object.defineProperty(HTMLElement.prototype, "focus", focusDescriptor);
});

const listed = hostModel([{ id: "app", sessions: [{ id: "session-a", state: "idle" }] }]);

const plainSession = listed.sessions.get("session-a")?.session;

if (plainSession === undefined) throw new Error("the fixture lists session-a");

const session = {
  ...plainSession,
  harness: "claude",
  cwd: "/repo",
  contextUsage: new ContextUsage({ usedTokens: 124_000, windowTokens: 200_000 }),
};

const sessionB = { ...session, id: SessionId.make("session-b") };

type Shown = typeof session;

const mount = () => {
  const bridge = installFakeBridge();

  bridge.answerOk("harness.commands", {
    harness: "claude",
    cwd: "/repo",
    fetchedAt: "2026-11-10T00:00:00.000Z",
    commands: [
      {
        name: "compact",
        sigil: "/",
        description: "Compact the conversation",
        argumentHint: null,
        kind: "command",
        source: "built-in",
        plugin: null,
        run: "text",
        action: null,
        template: null,
      },
    ],
  });
  bridge.answer("harness.models", () => new Promise(() => undefined));
  // Session A's Usage has a reported cost; B's ask is refused.
  bridge.answer("usage.query", ({ sessionId }) =>
    sessionId === session.id
      ? { ok: true, value: spendOf(1.23) }
      : { ok: false, error: { code: "Unsupported", message: "test" } }
  );
  const view = hostView(HOST);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["harness.commands", "usage"] } }],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const tree = (shown: Shown) => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <input aria-label="Prompt" />
        <ContextReadout
          hostKey={HOST}
          session={shown}
          label="Context 62%"
          detail="124k of 200k"
          turnNumber={3}
        />
      </TooltipProvider>
    </AppProvider>
  );

  const screen = render(tree(session));

  return Object.assign(screen, { show: (shown: Shown) => screen.rerender(tree(shown)) });
};

const spendOf = (usd: number): UsageQueryView => ({
  report: {
    buckets: [
      {
        hour: "2026-11-10T00:00:00.000Z",
        harness: "claude",
        model: "opus-5",
        sessionId: session.id,
        tokens: {
          input: 900,
          cacheRead: 100,
          cacheWrite: 0,
          output: 0,
          reasoning: 0,
          cacheWrite1h: 0,
        },
        reportedCost: {
          usd,
          tokens: {
            input: 900,
            cacheRead: 100,
            cacheWrite: 0,
            output: 0,
            reasoning: 0,
            cacheWrite1h: 0,
          },
        },
        longContext: [],
      },
    ],
    indexedAt: "2026-11-10T00:00:00.000Z",
    indexing: false,
    codexbarFound: false,
  },
  estimates: [],
  pricesFetchedAt: null,
});

const openByClick = async (screen: ReturnType<typeof mount>) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId("session-context"));
  });

  return screen.findByTestId("context-card");
};

test("traced: after Compact now, a hover that opens the card leaves focus in the prompt", async () => {
  const screen = mount();
  const chip = screen.getByTestId("session-context");

  await act(async () => {
    fireEvent.click(chip);
  });
  const compact = await screen.findByTestId("context-compact");

  // A click moves focus into the card.
  await waitFor(() => expect(focused).toContain("context-card"));

  await act(async () => {
    fireEvent.click(compact);
  });
  await waitFor(() => expect(screen.queryByTestId("context-card")).toBeNull());

  const prompt = screen.getByLabelText("Prompt");

  prompt.focus();
  focused = [];
  await act(async () => {
    fireEvent.pointerMove(chip, { pointerType: "mouse" });
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
  });
  await screen.findByTestId("context-card", {}, { timeout: 1500 });

  await act(async () => {
    await Promise.resolve();
  });
  expect(focused).not.toContain("context-card");
});

test("the card shows this session's spend, never the last session's, and none after a failed ask", async () => {
  const screen = mount();

  expect((await openByClick(screen)).textContent).toContain("$1.23");
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  });

  screen.show(sessionB);
  const card = await openByClick(screen);

  await act(async () => {
    await Promise.resolve();
  });
  expect(card.textContent).not.toContain("$1.23");
});

const walk = walkMachine(contextOpenMachine, {
  events: [{ type: "hovered" }, { type: "clicked" }, { type: "closed" }],
});

test("focus moves in only by a click, and every close forgets how the card was opened", () => {
  expect(walk.states.map((s) => String(s.value)).toSorted()).toEqual([
    "closed",
    "focused",
    "hover",
  ]);

  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "closed") expect(nextState.value).toBe("closed");

    if (event.type === "hovered")
      expect(nextState.matches("focused")).toBe(state.matches("focused"));

    if (event.type === "clicked") expect(nextState.value).toBe("focused");
  }
});
