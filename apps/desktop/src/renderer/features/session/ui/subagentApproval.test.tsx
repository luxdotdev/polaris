/** A Polaris Subagent's Approval in its parent's conversation: every card kind carries its moon and name. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ApprovalRequest,
  ComputerUseItem,
  ComputerUseRequest,
  ComputerUseState,
  ComputerUseStatus,
  RequestId,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { FIXTURE_DATA_TARGET } from "../../data/preview/fixtures.ts";
import { STAGING_POST } from "../../requests/preview/approvalFixtures.ts";
import { fixtureAppState, HOST } from "../../traces/preview/appState.ts";
import { FIXTURE_CHECKOUT, FIXTURE_SESSION } from "../../traces/preview/fixtures.ts";
import type { RosterRow } from "../model/subagents.ts";
import { ConversationRow, type RowContext } from "./rows.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const NEON = SessionId.make("s-neon");

const roster: ReadonlyArray<RosterRow> = [
  {
    id: "sub-neon",
    index: 1,
    agent: "neon",
    harness: "antigravity",
    session: NEON,
    task: "Split the parser",
    status: "working",
    working: true,
    startedAt: "2026-12-09T10:00:00.000Z",
    endedAt: null,
  },
];

const none = () => {};

const ctx: Pick<RowContext, "harness" | "diff" | "where" | "onRespond" | "subagents"> = {
  harness: "claude",
  diff: { hostKey: HOST, cwd: FIXTURE_CHECKOUT.checkout, sessionId: FIXTURE_SESSION },
  where: "local",
  onRespond: none,
  subagents: roster,
};

const plain = (kind: ApprovalRequest["kind"], extra: Partial<ApprovalRequest> = {}) =>
  new ApprovalRequest({
    id: RequestId.make(`r-${kind}`),
    sessionId: NEON,
    turnId: TurnId.make("t-neon"),
    kind,
    title: "Which parser should I keep?",
    detail: "bun test parser",
    options: ["The fast one", "The strict one"],
    openedAt: "2026-12-09T10:01:00.000Z",
    ...extra,
  });

const asked = (kind: ApprovalRequest["kind"], extra: Partial<ApprovalRequest> = {}) =>
  plain(kind, { ...extra, subagent: { sessionId: NEON, name: "neon" } });

const SECRET = { title: "Ledger API token", placeholder: "lk_…" };

const ORIGIN = { title: `Send to ${STAGING_POST.origin}`, origin: STAGING_POST };

type Kind = readonly [string, ApprovalRequest["kind"], Partial<ApprovalRequest>];

const KINDS: ReadonlyArray<Kind> = [
  ["command", "command", {}],
  ["question", "question", {}],
  ["secret", "secret", SECRET],
  ["data source", "tool", { title: "Read analytics", dataSource: FIXTURE_DATA_TARGET }],
  ["origin", "tool", ORIGIN],
  [
    "computer use",
    "computer-use",
    {
      computerUse: new ComputerUseRequest({
        state: ComputerUseState.cases.Off.make({}),
        app: "Simulator",
        reason: "To check the parser's error screen",
      }),
    },
  ],
];

const COMPUTER_USE_OFF = new ComputerUseStatus({
  state: ComputerUseState.cases.Off.make({}),
  checkedAt: "2026-12-09T10:00:00.000Z",
});

const mount = (request: ApprovalRequest) => {
  const store = createStore<AppState>(() => fixtureAppState());

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <ConversationRow
          row={{ kind: "approval", key: request.id, request, settled: null, wrote: null }}
          // SAFETY: an approval row reads only these fields of its context.
          ctx={ctx as RowContext}
        />
      </TooltipProvider>
    </AppProvider>
  );

  // Computer use's card shows once the Host says how it stands.
  act(() => {
    for (const feed of bridge.feeds("computerUse.watch"))
      feed.listener.items([ComputerUseItem.cases.Status.make({ status: COMPUTER_USE_OFF })]);
  });
};

describe("a Polaris Subagent's Approval in its parent (ENG-1426)", () => {
  test.each(KINDS)("the %s card carries the Subagent's moon and name", (_label, kind, extra) => {
    mount(asked(kind, extra));

    const tag = screen.getByTestId("subagent-approval-tag");

    expect(tag.textContent).toBe("neon");
    // The moon, before the name, from the roster row the request's own session finds.
    expect(tag.childElementCount).toBe(2);
  });

  test.each(KINDS)("the lead's own %s card has no Subagent tag", (_label, kind, extra) => {
    mount(plain(kind, extra));

    // The card itself is there.
    expect(document.querySelector("[data-approval-id]")?.textContent).toMatch(/\S/);
    expect(screen.queryByTestId("subagent-approval-tag")).toBeNull();
  });

  test("its Secret is asked for by the Subagent and saved on its own session", async () => {
    const request = asked("secret", SECRET);

    mount(request);
    expect(screen.getByText(/^neon /)).not.toBeNull();

    const input = screen.getByLabelText("Ledger API token");

    if (!(input instanceof HTMLInputElement)) throw new Error("not an input");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "lk_live_42" } });
    fireEvent.keyUp(input, { key: "a" });
    await act(async () => fireEvent.submit(input));

    expect(bridge.sent("secret.provide")).toEqual([
      { hostKey: HOST, sessionId: NEON, requestId: request.id, value: "lk_live_42" },
    ]);
  });

  test("its origin card names the Subagent, not the parent session's title", () => {
    mount(asked("tool", ORIGIN));

    expect(within(screen.getByTestId("origin-approval")).getByText(/^neon wants/)).not.toBeNull();
  });

  test("its question card speaks for the Subagent's own Harness, not the parent's", () => {
    mount(asked("question"));

    expect(screen.getByText("Antigravity CLI needs an answer")).not.toBeNull();
    expect(screen.queryByText(/Claude Code needs an answer/)).toBeNull();
  });
});
