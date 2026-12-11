import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { SessionId, Subagent, SubagentId, TurnId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { openSubagent } from "../output/actions.ts";
import { SessionOutput } from "./SessionOutput.tsx";
import { subagentClockOf, subagentLiveOf } from "./subagentLive.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const sessionId = SessionId.make("s1");

const searcher = {
  subagent: new Subagent({
    id: SubagentId.make("a-search"),
    sessionId,
    turnId: TurnId.make("t0"),
    parentItemId: "a-search",
    title: "Search the store for dropped items",
    agent: "Explore",
    model: null,
    background: true,
    status: "working",
    startedAt: "2026-10-01T00:00:00.000Z",
    endedAt: null,
  }),
  items: [TurnItem.cases.AssistantMessage.make({ id: "m1", text: "Reading sessionModel.ts" })],
  live: new Map(),
};

const MODEL: SessionModel = {
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: { ...asPlain(sessionFixture), state: "working" },
  turns: [
    {
      turn: turnWith({ id: TurnId.make("t0"), index: 0, status: "working" }),
      items: [],
      live: new Map(),
      subagents: [searcher],
    },
  ],
  pendingApprovals: [],
};

let hosts = 0;

/** A Harness's own Subagent at work, shown in Output, with its Host reconnecting. */
const mountAway = () => {
  hosts += 1;
  const hostKey = `live-host-${hosts}`;

  installFakeBridge().refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, state: "reconnecting" } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: MODEL },
  }));

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionOutput hostKey={hostKey} sessionId={sessionId} />
      </TooltipProvider>
    </AppProvider>
  );

  act(() => openSubagent({ hostKey, workspaceId: "w1" }, sessionId, "a-search"));

  return screen;
};

describe("a Harness's Subagent at work while its Host is away", () => {
  test("its pane says the Host is away and stills, as its tab does, rather than reading working", () => {
    const screen = mountAway();

    expect(screen.getByTestId("subagent-status").textContent).toMatch(/^Reconnecting/);
    expect(screen.getByTestId("subagent-pane-transcript").getAttribute("data-feed")).toBe("away");
  });
});

const DOMAINS = {
  status: ["working", "completed", "failed", "interrupted"],
  ownWorking: [false, true],
  feed: [undefined, "loading", "empty", "live", "stale", "away"],
  away: [false, true],
} as const;

describe("subagentLiveOf, over every roster status, own session, feed and Host", () => {
  test("it moves exactly when it works, its Host is connected and what shows is current", () => {
    forEveryCombination(DOMAINS, (input) => {
      const works = input.status === "working" || input.ownWorking;
      const current = !input.away && !["loading", "stale", "away"].includes(input.feed ?? "live");

      expect(Predicate.isTagged(subagentLiveOf(input), "Working")).toBe(works && current);
    });
  });

  test("a Subagent that works never reads as done, and the Host away always reads as away", () => {
    forEveryCombination(DOMAINS, (input) => {
      const live = subagentLiveOf(input);
      const works = input.status === "working" || input.ownWorking;

      expect(Predicate.isTagged(live, "Done")).toBe(!works);

      if (works && input.away) expect(live).toEqual(subagentLiveOf({ ...input, feed: "away" }));
    });
  });

  test("the clock runs only while it moves, and shows nothing for a finish with no end time", () => {
    forEveryCombination({ ...DOMAINS, endedAt: [null, "2026-10-01T00:00:30.000Z"] }, (input) => {
      const live = subagentLiveOf(input);
      const clock = subagentClockOf(live, input.endedAt);

      expect(clock === "running").toBe(
        input.endedAt === null && Predicate.isTagged(live, "Working")
      );
      expect(clock === "none").toBe(input.endedAt === null && Predicate.isTagged(live, "Done"));
    });
  });
});
