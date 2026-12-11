import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Match, Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { pickTab } from "../output/front/index.ts";
import { type OutputPaneInput, outputPaneOf } from "./outputPane.ts";
import { SessionOutput } from "./SessionOutput.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const sessionId = SessionId.make("s1");

/** A feed whose Snapshot isn't in yet: no session, no Turns. */
const BEFORE_SNAPSHOT: SessionModel = {
  // SAFETY: any positive sequence stands for a feed that has started.
  sequence: 1 as SessionModel["sequence"],
  synchronized: false,
  session: null,
  turns: [],
  pendingApprovals: [],
  comments: [],
};

let hosts = 0;

const mount = () => {
  hosts += 1;
  const hostKey = `pane-host-${hosts}`;

  installFakeBridge();
  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [view],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: BEFORE_SNAPSHOT },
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

  return { screen, hostKey };
};

describe("the pane under Output's tab strip", () => {
  test("the Browser picked before the session's Snapshot shows its pane waiting, never Changes", () => {
    const { screen, hostKey } = mount();

    act(() => pickTab(hostKey, sessionId, "browser"));

    expect(screen.getByTestId("output-tab-browser").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("diff-empty")).toBeNull();
    expect(screen.getByTestId("output-pane-waiting")).not.toBeNull();
  });
});

const TABS = [
  "changes",
  "constellation",
  "logbook",
  "data",
  "traces",
  "browser",
  "simulator",
  "aside",
] as const;

const DOMAINS = {
  front: TABS,
  subagent: [false, true],
  session: [false, true],
  data: [false, true],
  traces: [false, true],
  lead: [false, true],
};

/** The pane each tab draws when it can. */
const PANE_OF = {
  changes: "Changes",
  constellation: "Lead",
  logbook: "Lead",
  data: "Data",
  traces: "Traces",
  browser: "Browser",
  simulator: "Simulator",
  aside: "Aside",
} as const;

/** What a tab's body needs before it can show. */
const needs = (input: OutputPaneInput): boolean =>
  Match.value(input.front).pipe(
    Match.when("browser", () => input.session),
    Match.when("simulator", () => input.session),
    Match.when("data", () => input.data),
    Match.when("traces", () => input.traces),
    Match.when("constellation", () => input.lead),
    Match.when("logbook", () => input.lead),
    Match.orElse(() => true)
  );

describe("outputPaneOf, over every front tab, Subagent and body input", () => {
  test("the pane is the pressed tab's, or that tab waiting exactly when its body's input is missing", () => {
    forEveryCombination(DOMAINS, (input) => {
      const pane = outputPaneOf(input);
      const pressed = input.subagent ? "Subagent" : PANE_OF[input.front];
      const waits = !input.subagent && !needs(input);

      expect(pane._tag).toBe(waits ? "Waiting" : pressed);
    });
  });

  test("Changes shows exactly under the Changes tab with no Subagent over it", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(Predicate.isTagged(outputPaneOf(input), "Changes")).toBe(
        !input.subagent && input.front === "changes"
      );
    });
  });
});
