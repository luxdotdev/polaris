/** 21-1: the composer answers a Harness's question as its card does: once, until a refusal. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { ApprovalQuestion, ApprovalRequest, QuestionOption } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import type { Result, RequestOutput } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS, MODELS, QUESTION } from "../../needs-you/preview/fixtures.ts";
import { question } from "../preview/questionScene.ts";
import { patchSessionUi, readSessionUi, uiKey } from "../state.ts";
import { SessionIntent } from "./SessionIntent.tsx";
import { drained } from "../drain.testing.ts";
import { withoutIdleWork } from "../idle.testing.ts";

type Ack = Result<RequestOutput<"dispatch">>;

let bridge: FakeBridge;

let key = "";

/** Each dispatch waits here until the test answers it, as a Daemon still deciding. */
let pending: Array<(ack: Ack) => void>;

withoutIdleWork();

const SIZES = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;

// What another file put on the prototype comes back after each test.
const originals = SIZES.map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const
);

beforeEach(() => {
  // The conversation is virtualized: with no layout in happy-dom it would show no rows.
  for (const name of SIZES)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => 800 });
  pending = [];
  bridge = installFakeBridge();
  bridge.answer("dispatch", () => new Promise<Ack>((resolve) => pending.push(resolve)));
  bridge.answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-11-09T00:00:00.000Z",
  });
});

afterEach(async () => {
  // A test may end with an answer still out: refuse it while its session is mounted.
  await refuseAll();

  for (const [name, descriptor] of originals)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, descriptor);
  cleanup();
  // Every test asks the fixture's session: its card's progress and draft start over.
  patchSessionUi(key, () => ({ question: null, draft: "" }));
  standInBridge(null);
});

const page = () => within(document.body);

const settle = () => act(async () => await drained());

const answers = () =>
  bridge.sent("dispatch").filter(({ command }) => Predicate.isTagged(command, "RespondToApproval"));

/** Each RespondToApproval's decision. */
const decisions = () =>
  answers().flatMap(({ command }) =>
    Predicate.isTagged(command, "RespondToApproval") ? [command.decision] : []
  );

const refuseAll = async () => {
  for (const resolve of pending.splice(0))
    resolve({ ok: false, error: { code: "CommandRejected", message: "CommandRejected: not now" } });
  await settle();
};

const mount = (model: SessionModel) => {
  const session = model.session!;

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS.map((h) => ({
      ...h,
      status: {
        ...h.status,
        capabilities: h.status.capabilities.filter((c) => c !== "harness.spinner-verbs"),
      },
    })),
    hostModels: MODELS,
    sessions: { [sessionKey(QUESTION.hostKey, session.id)]: model },
  }));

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
        <SessionIntent hostKey={QUESTION.hostKey} sessionId={session.id} />
      </TooltipProvider>
    </AppProvider>
  );

  key = uiKey(QUESTION.hostKey, session.id);
};

/** `text` as the composer's draft (the editor writes it there), then ↵ in the composer. */
const typeAnswer = async (text: string) => {
  await act(async () => patchSessionUi(key, () => ({ draft: text })));
  await act(async () => {
    page()
      .getByTestId("composer-input")
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
  });
  await settle();
};

/** The fixture's session with a request of two questions. */
const twoQuestions = (): SessionModel => {
  const model = question();
  const asked = model.pendingApprovals[0]!;

  return {
    ...model,
    pendingApprovals: [
      new ApprovalRequest({
        id: asked.id,
        sessionId: asked.sessionId,
        turnId: asked.turnId,
        kind: asked.kind,
        title: asked.title,
        detail: asked.detail,
        openedAt: asked.openedAt,
        options: [],
        questions: [
          new ApprovalQuestion({
            header: "Tile",
            question: "Which tile size?",
            options: ["20px", "18px"].map(
              (label) => new QuestionOption({ label, description: null })
            ),
            multiSelect: false,
          }),
          new ApprovalQuestion({
            header: "Density",
            question: "Which density first?",
            options: ["Compact", "Comfortable"].map(
              (label) => new QuestionOption({ label, description: null })
            ),
            multiSelect: false,
          }),
        ],
      }),
    ],
  };
};

test("while the card's answer is out, the composer sends no second one; a refusal lets it", async () => {
  mount(question());
  await settle();

  fireEvent.click(page().getByText("Keep 20px, as DESIGN.md says"));
  await settle();
  expect(page().getByTestId("question-sent")).not.toBeNull();

  await typeAnswer("Use 19px instead");
  expect(answers()).toHaveLength(1);

  await refuseAll();
  expect(page().queryByTestId("question-sent")).toBeNull();

  await typeAnswer("Use 19px instead");
  expect(answers()).toHaveLength(2);
});

test("the composer's answer marks the card sent; a refusal opens both again", async () => {
  mount(question());
  await settle();
  await typeAnswer("Use 19px instead");

  expect(decisions()).toMatchObject([{ text: "Use 19px instead" }]);
  expect(page().getByTestId("question-sent")).not.toBeNull();

  // The card is held too: its answers send nothing more.
  fireEvent.click(page().getByText("Keep 20px, as DESIGN.md says"));
  await settle();
  expect(answers()).toHaveLength(1);

  await refuseAll();
  expect(page().queryByTestId("question-sent")).toBeNull();
  expect(readSessionUi(key).draft).toBe("Use 19px instead");
});

test("answering the last of several questions in the composer holds the card", async () => {
  mount(twoQuestions());
  await settle();

  fireEvent.click(page().getByText("20px"));
  await settle();
  await typeAnswer("Both at once");

  expect(decisions()).toMatchObject([{ answers: [["20px"], ["Both at once"]] }]);
  expect(page().getByTestId("question-sent")).not.toBeNull();

  await typeAnswer("Comfortable after all");
  expect(answers()).toHaveLength(1);
  expect(page().getByTestId("question-sent")).not.toBeNull();
});
