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
import { CATCHING_UP } from "./subagentGate.ts";
import { SubagentLive, subagentClockOf, subagentFeedOf, subagentLiveOf } from "./subagentLive.ts";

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

const modelWith = (items: ReadonlyArray<TurnItem>): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: { ...asPlain(sessionFixture), state: "working" },
  turns: [
    {
      turn: turnWith({ id: TurnId.make("t0"), index: 0, status: "working" }),
      items: [],
      live: new Map(),
      subagents: [{ ...searcher, items }],
    },
  ],
  pendingApprovals: [],
});

let hosts = 0;

/** A Harness's own Subagent at work, shown in Output, with its Host reconnecting. */
const mountAway = (items: ReadonlyArray<TurnItem> = searcher.items) => {
  hosts += 1;
  const hostKey = `live-host-${hosts}`;

  installFakeBridge().refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, state: "reconnecting" } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: modelWith(items) },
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

  test("with nothing in its transcript yet, it says the Host is away, not that nothing happened", () => {
    const screen = mountAway([]);

    expect(screen.getByTestId("subagent-feed-note").textContent).toMatch(/^Reconnecting/);
    expect(screen.getByTestId("subagent-stop-unable").getAttribute("aria-label")).toMatch(
      /: Reconnecting/
    );
  });
});

const DOMAINS = {
  status: ["working", "completed", "failed", "interrupted"],
  ownWorking: [false, true],
  feed: [undefined, "loading", "empty", "live", "stale", "away"],
  away: [null, "Reconnecting to Devbox"],
} as const;

const works = (input: { readonly status: string; readonly ownWorking: boolean }) =>
  input.status === "working" || input.ownWorking;

/** What the feed can say, written out rather than computed: the spec the view must meet. */
const FEED_SAYS = {
  loading: "Loading",
  empty: "Current",
  live: "Current",
  stale: "CatchingUp",
  away: "CatchingUp",
} as const;

describe("subagentFeedOf, over every feed and Host", () => {
  test("the Host away always wins, with its reason; else the feed says what it can", () => {
    forEveryCombination({ feed: DOMAINS.feed, away: DOMAINS.away }, (input) => {
      const view = subagentFeedOf(input);
      const tag = input.away === null ? FEED_SAYS[input.feed ?? "live"] : "Away";

      expect(view._tag).toBe(tag);
      expect(Predicate.isTagged(view, "Away") ? view.reason : null).toBe(input.away);
      expect(Predicate.isTagged(view, "Current") ? view.empty : null).toBe(
        tag === "Current" ? input.feed === "empty" : null
      );
    });
  });
});

describe("subagentLiveOf, over every roster status, own session, feed and Host", () => {
  test("it moves exactly when it works, its Host is connected and what shows is current", () => {
    forEveryCombination(DOMAINS, (input) => {
      const current = input.away === null && FEED_SAYS[input.feed ?? "live"] === "Current";

      expect(Predicate.isTagged(subagentLiveOf(input), "Working")).toBe(works(input) && current);
    });
  });

  test("done exactly when nothing works, with the roster's own status", () => {
    forEveryCombination(DOMAINS, (input) => {
      const live = subagentLiveOf(input);

      const done: string | null = Predicate.isTagged(live, "Done") ? live.status : null;

      expect(done).toBe(works(input) ? null : input.status);
    });
  });

  test("stilled says why: its Host away with the Host's reason, else catching up", () => {
    forEveryCombination(DOMAINS, (input) => {
      const live = subagentLiveOf(input);
      const current = input.away === null && FEED_SAYS[input.feed ?? "live"] === "Current";
      const stilled = works(input) && !current;

      const expected = !stilled
        ? null
        : input.away === null
          ? { why: "catchingUp", reason: CATCHING_UP }
          : { why: "away", reason: input.away };

      const got: { readonly why: string; readonly reason: string } | null = Predicate.isTagged(
        live,
        "Stilled"
      )
        ? { why: live.why, reason: live.reason }
        : null;

      expect(got).toEqual(expected);
    });
  });

  test("the clock runs while it moves, stands still while stilled, and is a span only once done", () => {
    forEveryCombination({ ...DOMAINS, endedAt: [null, "2026-10-01T00:00:30.000Z"] }, (input) => {
      const live = subagentLiveOf(input);
      const clock = subagentClockOf(live, input.endedAt);

      const expected = SubagentLive.$match(live, {
        Working: () => "Running",
        Stilled: () => "Still",
        Done: () => (input.endedAt === null ? "None" : "Ended"),
      });

      const tag: string = clock._tag;

      expect(tag).toBe(expected);
      expect(Predicate.isTagged(clock, "Ended") ? clock.endedAt : null).toBe(
        Predicate.isTagged(live, "Done") ? input.endedAt : null
      );
    });
  });

  test("a finished Polaris Subagent its own session restarted runs its clock again (live repro)", () => {
    const live = subagentLiveOf({
      status: "completed",
      ownWorking: true,
      feed: "live",
      away: null,
    });

    expect(subagentClockOf(live, "2026-10-01T00:00:30.000Z")._tag).toBe("Running");
  });
});
