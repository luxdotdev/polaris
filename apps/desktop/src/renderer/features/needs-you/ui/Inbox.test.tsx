import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import {
  AgentSession,
  AnswerAction,
  type ApprovalRequest,
  ConstellationQuestion,
  LEAD_QUESTION_ATTEMPT_ID,
  OpenQuestion,
  TurnId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../bridge.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { C1, HOSTS, MODELS } from "../../sessions/preview/fixtures.ts";
import { buildConstellationInbox } from "../model/constellation.ts";
import { ConstellationGroups } from "./ConstellationGroups.tsx";
import { fixtureDataApproval, FIXTURE_SESSIONS } from "../../data/preview/fixtures.ts";
import { DATA_AT, dataHost, dataHostModel } from "../../data/preview/scene.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { cardActions } from "../cardActions.ts";
import { NeedsYouInbox } from "./Inbox.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
  cardActions.clear();
});

const renderInShell = (state: AppState, children: ReactNode) => {
  const store = createStore<AppState>(() => state);

  render(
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
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );
};

/** The inbox with Backfill currency Needs You on `request`. */
const mount = (request: ApprovalRequest) => {
  const model = dataHostModel();
  const sessions = new Map(model.sessions);
  const entry = sessions.get(FIXTURE_SESSIONS.backfill.id);

  if (entry === undefined) throw new Error("No backfill session in the scene");
  sessions.set(entry.session.id, {
    ...entry,
    session: new AgentSession({ ...entry.session, state: "needs-you" }),
    pendingApprovals: [request],
  });

  renderInShell(
    {
      ...initialState,
      hosts: [dataHost()],
      hostModels: { [DATA_AT.hostKey]: { ...model, sessions } },
    },
    <NeedsYouInbox />
  );

  return within(document.body).getByTestId("needs-you-card");
};

test("a Data Source Approval offers Allow once and Deny, never Always here (F4, V-382)", () => {
  const card = mount(fixtureDataApproval(FIXTURE_SESSIONS.backfill.id, TurnId.make("turn-5")));

  expect(within(card).getByRole("button", { name: "Allow once" })).not.toBeNull();
  expect(within(card).queryByRole("button", { name: "Always here" })).toBeNull();
});

test("any other approval still offers Always here", () => {
  const { dataSource: _target, ...rest } = fixtureDataApproval(
    FIXTURE_SESSIONS.backfill.id,
    TurnId.make("turn-5")
  );

  const command: ApprovalRequest = {
    ...rest,
    kind: "command",
    title: "Run bun test",
    detail: "bun test",
  };

  expect(within(mount(command)).getByRole("button", { name: "Always here" })).not.toBeNull();
});

test("a command with a hidden part says so and opens its session instead of Approve (V-547)", () => {
  const { dataSource: _target, ...rest } = fixtureDataApproval(
    FIXTURE_SESSIONS.backfill.id,
    TurnId.make("turn-5")
  );

  const card = mount({
    ...rest,
    kind: "command",
    title: "curl -H [secret] acme.test",
    detail: "Check the deploy",
    commandText: "curl -H [secret] acme.test",
    textExact: false,
  });

  const buttons = within(card)
    .getAllByRole("button")
    .map((button) => button.textContent);

  expect(card.textContent).toContain("curl -H [secret] acme.test");
  expect(card.textContent).toContain("Part of this command is hidden because it holds a secret.");
  expect(buttons.slice(1)).toEqual(["Open session", "Deny"]);
});

test("inspector approval never offers Always here", () => {
  const { dataSource: _source, ...base } = fixtureDataApproval(
    FIXTURE_SESSIONS.backfill.id,
    TurnId.make("turn-5")
  );

  const card = mount({
    ...base,
    kind: "tool",
    textExact: true,
    title: "Profile Node process 42 for 5 s",
    detail:
      "node server.js · pid 42 · Node · profile for 5 s\nwhile attached, any local process can run code in it",
    profileAttach: { pid: 42, command: "node server.js", runtime: "node", seconds: 5 },
  });

  expect(within(card).getByRole("button", { name: "Approve" })).not.toBeNull();
  expect(within(card).queryByRole("button", { name: "Always here" })).toBeNull();
});

test("a Lead question in Needs you can be answered without a worker Attempt", async () => {
  const bridge = installFakeBridge();

  const question = new OpenQuestion({
    attemptId: LEAD_QUESTION_ATTEMPT_ID,
    question: new ConstellationQuestion({
      id: "q1",
      to: "user",
      text: "Which data format should we use?",
      blocking: true,
    }),
    askedAt: "2026-10-01T12:00:00Z",
    routedTo: "user",
  });

  const view = { ...C1, constellation: { ...C1.constellation, openQuestions: [question] } };

  const { groups } = buildConstellationInbox({
    hosts: HOSTS,
    models: MODELS,
    views: { local: [view] },
  });

  renderInShell(initialState, <ConstellationGroups groups={groups} now={Date.now()} />);

  const inbox = within(document.body);
  expect(inbox.getByText("The lead asks you")).not.toBeNull();
  fireEvent.click(inbox.getByRole("button", { name: "Answer" }));
  fireEvent.change(inbox.getByLabelText(/answer the lead/i), { target: { value: "  Use CSV.  " } });
  fireEvent.click(inbox.getByRole("button", { name: /send to the lead/i }));

  await waitFor(() =>
    expect(bridge.sent("constellation.answer")).toMatchObject([
      {
        hostKey: "local",
        constellationId: view.constellation.id,
        action: AnswerAction.cases.Question.make({
          attemptId: LEAD_QUESTION_ATTEMPT_ID,
          questionId: question.question.id,
          text: "Use CSV.",
        }),
      },
    ])
  );
});
