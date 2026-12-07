import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  AgentSession,
  type ConstellationState,
  SessionId,
  SessionStreamItem,
  Starter,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { emptyHostModel } from "../../../store/hostModel.ts";
import { seq, session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { applySessionItem, emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { C1 } from "../../sessions/preview/fixtures.ts";
import type { ConstellationRecord } from "../model/types.ts";
import { emptyConstellations } from "../model/types.ts";
import { type Allowed, buildRail, plainFacts, type ViewerRole } from "../model/index.ts";
import { type MenuActions, menuEntries } from "./menu.tsx";
import { type RowHandlers, RowView } from "./rows.tsx";
import { ViewerContext } from "./viewer.ts";
import { ConstellationOutput } from "./slots.tsx";
import { installConstellationClient, type MessageInput, type Outcome } from "../client.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const NAVIGATOR = SessionId.make("navigator");

const LEAD = C1.constellation.leadSessionId;

/** C1 as its Host has it: navigated by `navigatorSessionId`, in `state`. */
const recordOf = (state: ConstellationState, navigatorSessionId: SessionId | null) =>
  ({
    ...C1,
    constellation: { ...C1.constellation, state, navigatorSessionId },
    sequence: 0,
    proposals: [],
    handovers: [],
    digests: [],
    notifications: new Map(),
    progress: new Map(),
    messages: [],
  }) satisfies ConstellationRecord;

const agentSession = (id: SessionId, starter: AgentSession["starter"]) =>
  new AgentSession({ ...asPlain(sessionFixture), id, starter });

let hosts = 0;

/** `viewer`'s Output; the Lead was started by the Navigator, as `plan start` under one does. */
const mount = (viewer: SessionId, record: ConstellationRecord) => {
  hosts += 1;
  const hostKey = `navigator-host-${hosts}`;
  const bridge = installFakeBridge();
  const lead = agentSession(LEAD, Starter.cases.AgentSession.make({ sessionId: NAVIGATOR }));

  const snapshot = SessionStreamItem.cases.Snapshot.make({
    sequence: seq(1),
    session: agentSession(viewer, Starter.cases.User.make({})),
    turns: [],
    pendingApprovals: [],
    asides: [],
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(hostKey, "connected")],
    hostModels: {
      [hostKey]: {
        ...emptyHostModel,
        sessions: new Map([
          [
            LEAD,
            { session: asPlain(lead), pendingApprovals: [], lastTurnPreview: null, subagents: [] },
          ],
        ]),
      },
    },
    constellations: {
      [hostKey]: { ...emptyConstellations, byId: new Map([[record.constellation.id, record]]) },
    },
    sessions: { [sessionKey(hostKey, viewer)]: applySessionItem(emptySessionModel, snapshot) },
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
        <ConstellationOutput hostKey={hostKey} sessionId={viewer} />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, bridge };
};

type Screen = ReturnType<typeof mount>["screen"];

/** What the Output offers: its tabs, and its Message lead button. */
const offers = (screen: Screen) => ({
  constellation: screen.queryByTestId("output-tab-constellation") !== null,
  logbook: screen.queryByTestId("output-tab-logbook") !== null,
  messageLead: screen.queryByTestId("navigator-message-lead") !== null,
});

describe("a session's Output, by its role in C1", () => {
  test.each([
    [
      "the Navigator of a running one: the tabs, no verdicts, a way to the Lead",
      NAVIGATOR,
      recordOf("running", NAVIGATOR),
      { constellation: true, logbook: true, messageLead: true },
    ],
    [
      "the Navigator of a completed one, released: the tabs, read-only",
      NAVIGATOR,
      recordOf("completed", null),
      { constellation: true, logbook: true, messageLead: false },
    ],
    [
      "its Lead: the tabs and its verdicts",
      LEAD,
      recordOf("running", NAVIGATOR),
      { constellation: true, logbook: true, messageLead: false },
    ],
    [
      "a session that is both: the Lead",
      LEAD,
      recordOf("running", LEAD),
      { constellation: true, logbook: true, messageLead: false },
    ],
    [
      "a session unrelated to it: no tabs",
      SessionId.make("bystander"),
      recordOf("running", NAVIGATOR),
      { constellation: false, logbook: false, messageLead: false },
    ],
  ])("%s", (_name, viewer, record, expected) => {
    const { screen } = mount(viewer, record);

    expect(offers(screen)).toEqual(expected);
  });
});

describe("a Navigator's Message lead", () => {
  test("sends its note to the Lead as plain conversation", async () => {
    const { screen } = mount(NAVIGATOR, recordOf("running", NAVIGATOR));
    const sent: Array<MessageInput> = [];
    const refuse = () => Promise.resolve<Outcome>({ ok: false, message: "", fix: null });

    installConstellationClient({
      review: refuse,
      dispatch: refuse,
      answer: refuse,
      message: (_host, input) => {
        sent.push(input);

        return Promise.resolve({ ok: true, summary: "Sent" });
      },
      setState: refuse,
      loop: refuse,
      note: refuse,
      startWorker: refuse,
    });

    fireEvent.click(screen.getByTestId("navigator-message-lead"));
    const dialog = screen.getByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("Message"), {
      target: { value: "Hold B4 until the spec lands" },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByText("Send to the lead"));
      await Promise.resolve();
    });

    expect(
      sent.map((m) => ({
        constellationId: m.constellationId,
        target: m.target._tag,
        text: m.text,
        authority: m.authority,
      }))
    ).toEqual([
      {
        constellationId: C1.constellation.id,
        target: "Lead",
        text: "Hold B4 until the spec lands",
        authority: "conversation",
      },
    ]);
  });

  test("the rail's m key opens the same note, never the Navigator's composer", () => {
    const { screen } = mount(NAVIGATOR, recordOf("running", NAVIGATOR));

    fireEvent.keyDown(screen.getByTestId("constellation-rail"), { key: "m" });

    expect(within(screen.getByRole("dialog")).getByText("Message the lead")).not.toBeNull();
  });
});

const none = () => undefined;

const NO_MENU: MenuActions = {
  onReview: none,
  onApprove: none,
  onFocus: none,
  onOpenInReview: none,
  onMessageLead: none,
};

const NO_ROW = {
  onToggleGroup: none,
  onRetrySetup: none,
  onStartWorker: none,
  onProposal: none,
  onHandover: none,
  onRound: none,
  onLoop: none,
  menu: () => null,
};

const LEAD_ONLY = ["Accept…", "Send back…", "Approve", "Retry", "Start", "Accept", "Decline"];

/** Every row of C1's rail as `role` sees it, paused so its Claims in review offer verdicts. */
const leadButtons = (role: ViewerRole) => {
  const rail = buildRail(recordOf("paused", NAVIGATOR), plainFacts());
  const on: RowHandlers = { ...NO_MENU, ...NO_ROW };

  const screen = render(
    <ViewerContext.Provider value={{ role, sessionId: "viewer" }}>
      {rail.rows.map((row) => (
        <RowView key={row.key} row={row} on={on} large={false} step={16} />
      ))}
    </ViewerContext.Provider>
  );

  const labels = within(screen.container)
    .queryAllByRole("button")
    .map((b) => b.textContent ?? "")
    .filter((text) => LEAD_ONLY.includes(text));

  screen.unmount();

  return labels;
};

describe("Lead-only actions on the rail", () => {
  test("the Lead sees C1's verdicts; its Navigator sees none", () => {
    expect([leadButtons("lead").includes("Accept…"), leadButtons("navigator")]).toEqual([true, []]);
  });

  test("a Navigator's row menu has no verdicts, and no message once the Constellation ended", () => {
    const rail = buildRail(recordOf("running", NAVIGATOR), plainFacts());
    const review = rail.tasks.find((r) => r.projection.state === "review");
    const on: MenuActions = NO_MENU;

    if (review === undefined) throw new Error("C1 has a Task in review");

    const labels = (allowed: Allowed) =>
      menuEntries(review, on, allowed).flatMap((e) =>
        e != null && e !== false && e.kind !== "separator" && "label" in e ? [e.label] : []
      );

    expect([
      labels({ lead: true, message: true }),
      labels({ lead: false, message: true }),
      labels({ lead: false, message: false }),
    ]).toEqual([
      [
        "Approve",
        "Accept…",
        "Send back…",
        "Open in Review",
        `Focus ${review.task.id}`,
        "Message the lead about this",
        "Copy task ID",
      ],
      [
        `Open ${review.task.id}'s logbook`,
        "Open in Review",
        "Message the lead about this",
        "Copy task ID",
      ],
      [`Open ${review.task.id}'s logbook`, "Open in Review", "Copy task ID"],
    ]);
  });
});
