/** 21-1: a refused answer to a Harness's question opens its card again, in the conversation and the hover card. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS, MODELS, QUESTION } from "../../needs-you/preview/fixtures.ts";
import { NeedsYouCard } from "../../needs-you/ui/Hover.tsx";
import { question } from "../preview/questionScene.ts";
import { SessionIntent } from "./SessionIntent.tsx";

let bridge: FakeBridge;

// happy-dom has no idle callback; the Markdown preload it schedules never runs here.
globalThis.requestIdleCallback ??= () => 0;

const SIZES = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;

// What another file put on the prototype comes back after each test.
const originals = SIZES.map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const
);

beforeEach(() => {
  // The conversation is virtualized: with no layout in happy-dom it would show no rows.
  for (const name of SIZES)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => 800 });
  bridge = installFakeBridge();
  bridge.refuse("dispatch", { code: "CommandRejected", message: "CommandRejected: not now" });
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

afterEach(() => {
  for (const [name, descriptor] of originals)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, descriptor);
  cleanup();
  standInBridge(null);
});

const page = () => within(document.body);

const answers = () =>
  bridge.sent("dispatch").filter(({ command }) => Predicate.isTagged(command, "RespondToApproval"))
    .length;

const mount = (sessions: AppState["sessions"], children: ReactNode) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    // The Working strip's spinner verbs read `window.polaris`, which tests don't have.
    hosts: HOSTS.map((h) => ({
      ...h,
      status: {
        ...h.status,
        capabilities: h.status.capabilities.filter((c) => c !== "harness.spinner-verbs"),
      },
    })),
    hostModels: MODELS,
    sessions,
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
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );
};

/** Answers, lets the refusal land, then answers again: a card stuck on "Answer sent" can't. */
const answerTwice = async (first: string, second: string) => {
  fireEvent.click(page().getByText(first));
  await act(async () => {
    await Bun.sleep(5);
  });

  expect(answers()).toBe(1);
  expect(page().queryByTestId("question-sent")).toBeNull();
  fireEvent.click(page().getByText(second));
  await act(async () => {
    await Bun.sleep(5);
  });

  expect(answers()).toBe(2);
};

test("in the conversation, a refused answer opens the question card again", async () => {
  const model = question();
  const session = model.session!;

  mount(
    { [sessionKey(QUESTION.hostKey, session.id)]: model },
    <SessionIntent hostKey={QUESTION.hostKey} sessionId={session.id} />
  );

  await answerTwice("Keep 20px, as DESIGN.md says", "Use 18px, as the artboard shows");
});

test("in the hover card, a refused answer opens the question card again", async () => {
  const model = MODELS[QUESTION.hostKey];
  const entry = model?.sessions.get(QUESTION.sessionId);

  if (entry === undefined) throw new Error("the question fixture has no session");

  mount(
    {},
    <NeedsYouCard
      item={{
        key: "question",
        hostKey: QUESTION.hostKey,
        hostLabel: "Linux VM",
        workspace: "nj-homes",
        branch: null,
        entry,
        requests: entry.pendingApprovals,
        since: entry.pendingApprovals[0]?.openedAt ?? "",
      }}
    />
  );

  await answerTwice("Annual", "Monthly, converted before submit");
});
