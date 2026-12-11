/** 21-1: the hover card's question keeps the conversation's progress, so a sent answer stays sent. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey } from "../../session/state.ts";
import { HOSTS, MODELS, QUESTION } from "../preview/fixtures.ts";
import { NeedsYouCard } from "./Hover.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  // The Daemon never answers: the answer stays in flight.
  bridge.answer("dispatch", () => new Promise(() => undefined));
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  patchSessionUi(uiKey(QUESTION.hostKey, QUESTION.sessionId), () => ({ question: null }));
});

const page = () => within(document.body);

const answers = () =>
  bridge.sent("dispatch").filter(({ command }) => Predicate.isTagged(command, "RespondToApproval"))
    .length;

const hoverCard = () => {
  const entry = MODELS[QUESTION.hostKey]?.sessions.get(QUESTION.sessionId);

  if (entry === undefined) throw new Error("the question fixture has no session");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS,
    hostModels: MODELS,
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  return render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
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
      </TooltipProvider>
    </AppProvider>
  );
};

test("closing and reopening the hover card cannot answer a sent question again", async () => {
  const first = hoverCard();

  fireEvent.click(page().getByText("Annual"));
  await act(async () => undefined);
  expect(answers()).toBe(1);
  first.unmount();

  hoverCard();
  expect(page().getByTestId("question-sent").textContent).toBe("Answer sent");
  fireEvent.click(page().getByText("Monthly, converted before submit"));
  await act(async () => undefined);

  expect(answers()).toBe(1);
});
