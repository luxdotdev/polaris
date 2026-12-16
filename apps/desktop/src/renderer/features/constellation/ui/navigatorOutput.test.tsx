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
import type { ReactNode } from "react";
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
import { WorkerFocus } from "./focus.tsx";
import { ConstellationMessage, ConstellationOutput } from "./slots.tsx";
import { draftAbout, draftKey, leadKey, leadUi, patchLeadUi } from "../state.ts";
import { showLeadTab } from "../leadTab.ts";
import {
  installConstellationClient,
  ipcConstellationClient,
  type MessageInput,
  type Outcome,
} from "../client.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  installConstellationClient(ipcConstellationClient);
});

const NAVIGATOR = SessionId.make("navigator");

const LEAD = C1.constellation.leadSessionId;

/** C1 as its Host has it: navigated by `navigatorSessionId`, in `state`, started by a Navigator. */
const recordOf = (
  state: ConstellationState,
  navigatorSessionId: SessionId | null,
  navigator = true
) =>
  ({
    ...C1,
    constellation: {
      ...C1.constellation,
      state,
      navigatorSessionId,
      settings: { ...asPlain(C1.constellation.settings), navigator },
    },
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
const mount = (viewer: SessionId, record: ConstellationRecord, extra: ReactNode = null) => {
  hosts += 1;
  const hostKey = `navigator-host-${hosts}`;
  const bridge = installFakeBridge();

  // The completion card's stats stay Reading: an answer landing after the test is outside act.
  bridge.answer("constellation.stats", () => new Promise(() => undefined));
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
        {/* Mounted with the Intent in the app, whichever Output tab shows. */}
        <ConstellationMessage hostKey={hostKey} sessionId={viewer} />
        <ConstellationOutput hostKey={hostKey} sessionId={viewer} />
        {extra}
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, bridge, store, hostKey };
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
      "the agent that started a completed one as its own Lead, never a Navigator: no tabs",
      NAVIGATOR,
      recordOf("completed", null, false),
      { constellation: false, logbook: false, messageLead: false },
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

  test("a note still open when the Constellation ends closes, and its draft is dropped", () => {
    const { screen, store, hostKey } = mount(NAVIGATOR, recordOf("running", NAVIGATOR));

    fireEvent.click(screen.getByTestId("navigator-message-lead"));
    act(() => {
      store.setState(() => ({
        constellations: {
          [hostKey]: {
            ...emptyConstellations,
            byId: new Map([[C1.constellation.id, recordOf("completed", null)]]),
          },
        },
      }));
    });

    expect([screen.queryByRole("dialog"), leadUi(draftKey(hostKey, NAVIGATOR)).draft]).toEqual([
      null,
      null,
    ]);
  });

  test("the rail's m key opens the same note, never the Navigator's composer", () => {
    const { screen } = mount(NAVIGATOR, recordOf("running", NAVIGATOR));

    fireEvent.keyDown(screen.getByTestId("constellation-rail"), { key: "m" });

    expect(within(screen.getByRole("dialog")).getByText("Message the lead")).not.toBeNull();
  });
});

describe("the rail's a and s keys", () => {
  /** What pressing a, then s, on C1's Claim in review opens for `viewer`. */
  const opened = (viewer: SessionId) => {
    const record = recordOf("paused", NAVIGATOR);
    const { screen, hostKey } = mount(viewer, record);

    const review = buildRail(record, plainFacts()).tasks.find(
      (r) => r.projection.state === "review"
    );

    const key = leadKey(hostKey, LEAD);

    if (review === undefined) throw new Error("C1 has a Task in review");
    act(() => patchLeadUi(key, () => ({ selected: review.key })));

    const rail = within(screen.container).getByTestId("constellation-rail");

    const modes = (["a", "s"] as const).map((k) => {
      fireEvent.keyDown(rail, { key: k });
      const ui = leadUi(key);

      act(() => patchLeadUi(key, () => ({ review: null, focus: null, menu: null })));

      return ui.review?.mode ?? ui.menu ?? null;
    });

    screen.unmount();

    return modes;
  };

  test("open the Lead's verdicts, and nothing for its Navigator", () => {
    expect([opened(LEAD).every((o) => o !== null), opened(NAVIGATOR)]).toEqual([
      true,
      [null, null],
    ]);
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
  endConfirm: null,
  onConfirmEnd: none,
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

  test("a Navigator's row menu has no verdicts or Review, and no message once it ended", () => {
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
      [`Open ${review.task.id}'s logbook`, "Message the lead about this", "Copy task ID"],
      [`Open ${review.task.id}'s logbook`, "Copy task ID"],
    ]);
  });
});

describe("Message the lead, wherever it is asked from (02-2)", () => {
  test("a worker row's 'Message the lead about this' opens while the Lead's Output shows its Logbook", () => {
    const { screen, hostKey } = mount(LEAD, recordOf("running", NAVIGATOR));

    act(() => showLeadTab(hostKey, LEAD, "logbook"));
    act(() =>
      patchLeadUi(leadKey(hostKey, LEAD), () => ({
        draft: draftAbout("B1", "Session tokens", "recommend_and_return"),
      }))
    );

    expect(
      within(screen.getByRole("dialog")).getByText("Message the lead about B1")
    ).not.toBeNull();
  });

  test("an ended Constellation's Navigator never drops a draft the Lead's view holds", () => {
    const { hostKey } = mount(NAVIGATOR, recordOf("completed", null));
    const draft = draftAbout("B1", "Session tokens", "conversation");

    act(() => patchLeadUi(leadKey(hostKey, LEAD), () => ({ draft })));

    expect(leadUi(leadKey(hostKey, LEAD)).draft?.text).toBe(draft.text);
  });

  test("a new draft with the same title opens with its own text, not what was typed before", () => {
    const { screen, hostKey } = mount(LEAD, recordOf("running", NAVIGATOR));
    const key = leadKey(hostKey, LEAD);

    act(() =>
      patchLeadUi(key, () => ({ draft: draftAbout("B1", "Session tokens", "conversation") }))
    );
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Message"), {
      target: { value: "Typed for the first one" },
    });
    act(() =>
      patchLeadUi(key, () => ({
        draft: draftAbout("B1", "Session tokens", "may_decide_and_continue"),
      }))
    );

    expect(within(screen.getByRole("dialog")).getByLabelText("Message")).toHaveProperty(
      "value",
      "About B1 (Session tokens): "
    );
  });
});

describe("the Constellation tab's body (02-6)", () => {
  const withNoTasks = (state: ConstellationState): ConstellationRecord => {
    const record = recordOf(state, NAVIGATOR);

    return { ...record, constellation: { ...record.constellation, tasks: [], attempts: [] } };
  };

  test("a completed Constellation with no Tasks shows its completion card, not 'No tasks yet'", () => {
    const { screen } = mount(LEAD, withNoTasks("completed"));

    expect(screen.queryByText("No tasks yet")).toBeNull();
    expect(screen.getByTestId("completion-card")).not.toBeNull();
  });

  test("a filter that matches no Task says so instead of a blank rail", () => {
    const { screen, hostKey } = mount(LEAD, recordOf("running", NAVIGATOR));

    act(() => patchLeadUi(leadKey(hostKey, LEAD), () => ({ query: "nothing-is-called-this" })));

    expect(screen.getByText("No tasks match")).not.toBeNull();
  });
});

describe("the Logbook tab on a selected Task (02-1)", () => {
  /** The Lead's Logbook tab on B1, its Host able to serve the Logbook when `served`. */
  const onB1 = (served: boolean) => {
    const mounted = mount(LEAD, recordOf("running", NAVIGATOR));
    const { store, hostKey } = mounted;

    act(() => {
      store.setState((s) => ({
        hosts: s.hosts.map((h) => ({
          ...h,
          status: { ...h.status, capabilities: served ? ["constellation.logbook"] : [] },
        })),
      }));
      patchLeadUi(leadKey(hostKey, LEAD), () => ({ selected: "task:B1" }));
      showLeadTab(hostKey, LEAD, "logbook");
    });

    return mounted;
  };

  const page = {
    constellationId: C1.constellation.id,
    taskId: null,
    attempts: [],
    entries: [],
    cursor: 1,
  };

  test("a Host that can't serve the Logbook shows why, with no note field under it", () => {
    const { screen } = onB1(false);

    expect(screen.getByTestId("logbook-notice").textContent).toContain("Upgrade Polaris");
    expect(screen.queryByLabelText("Note on B1")).toBeNull();
  });

  test("a feed that ends before any page offers Read again, which opens it again", () => {
    const { screen, bridge } = onB1(true);
    const [feed] = bridge.feeds("constellation.logbook");

    act(() => feed?.listener.end?.(null));
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));

    expect(bridge.feeds("constellation.logbook")).toHaveLength(2);
  });

  test("a feed that fails after its pages keeps them and offers Read again", () => {
    const { screen, bridge } = onB1(true);
    const [feed] = bridge.feeds("constellation.logbook");

    act(() => {
      // SAFETY: `page` has every field of a LogbookPage, as plain data.
      feed?.listener.items([page as never]);
      feed?.listener.end?.({ code: "Unknown", message: "Stream closed" });
    });

    expect(screen.queryByText(/Couldn't read the logbook/)).toBeNull();
    expect(screen.getByLabelText("Note on B1")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Read again" })).not.toBeNull();
    expect(screen.getByText("The logbook stopped updating: Stream closed")).not.toBeNull();
  });

  test("a feed that fails before any page says why, with Read again and no note field", () => {
    const { screen, bridge } = onB1(true);
    const [feed] = bridge.feeds("constellation.logbook");

    act(() => feed?.listener.end?.({ code: "Unknown", message: "Stream closed" }));

    expect(screen.getByText("Couldn't read the logbook. Stream closed")).not.toBeNull();
    expect(screen.queryByLabelText("Note on B1")).toBeNull();
    expect(screen.getByRole("button", { name: "Read again" })).not.toBeNull();
  });

  test("B1, B2, then B1 again: a late end from the first feed leaves the live one alone", () => {
    const { screen, bridge, hostKey } = onB1(true);

    const select = (taskId: string) =>
      act(() => patchLeadUi(leadKey(hostKey, LEAD), () => ({ selected: `task:${taskId}` })));

    select("B2");
    select("B1");
    const [first, , live] = bridge.feeds("constellation.logbook");

    act(() => first?.listener.end?.({ code: "Unknown", message: "Stream closed" }));
    expect(screen.queryByText(/Couldn't read the logbook/)).toBeNull();

    // SAFETY: `page` has every field of a LogbookPage, as plain data.
    act(() => live?.listener.items([page as never]));
    expect(screen.getByLabelText("Note on B1")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Read again" })).toBeNull();
  });
});

describe("the Lead's Intent focused on a Task it can't show (02-5)", () => {
  const focusOn = (taskId: string) => {
    const record = recordOf("running", NAVIGATOR);

    return mount(
      LEAD,
      record,
      <WorkerFocus leadHostKey="unused" record={record} taskId={taskId} leadTitle="Lead" />
    ).screen;
  };

  test("a Task not in the graph says so, not that no worker started it", () => {
    expect(focusOn("Z9").getByTestId("focus-missing").textContent).toContain(
      "Z9 isn't in this constellation"
    );
  });

  test("a worker on a Host this app doesn't know says so, not that none started", () => {
    expect(focusOn("B1").getByTestId("focus-missing").textContent).toContain(
      "on a host this app isn't connected to"
    );
  });
});
