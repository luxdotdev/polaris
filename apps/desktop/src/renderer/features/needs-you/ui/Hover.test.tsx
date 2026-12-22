/** 21-1 and 07-4: the hover card's question keeps the conversation's progress, so a sent answer stays sent. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey } from "../../session/state.ts";
import { APPROVAL, HOSTS, MODELS, QUESTION } from "../preview/fixtures.ts";
import { NeedsYouCard, NeedsYouHover } from "./Hover.tsx";
import { backToRealTimers } from "../../session/timers.testing.ts";

let bridge: FakeBridge;

beforeEach(() => {
  jest.useFakeTimers();
  bridge = installFakeBridge();
  // The Daemon never answers: the answer stays in flight.
  bridge.answer("dispatch", () => new Promise(() => undefined));
});

afterEach(() => {
  cleanup();
  backToRealTimers();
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

const waitMs = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

/** The app with the approval fixture waiting, or answered (no request left). */
const hoverStore = () =>
  createStore<AppState>(() => ({ ...initialState, hosts: HOSTS, hostModels: MODELS }));

const answeredModels = (): AppState["hostModels"] => {
  const model = MODELS[APPROVAL.hostKey];

  if (model === undefined) throw new Error("the approval fixture has no Host");
  const sessions = new Map(model.sessions);
  const entry = sessions.get(APPROVAL.sessionId);

  if (entry === undefined) throw new Error("the approval fixture has no session");
  sessions.set(APPROVAL.sessionId, { ...entry, pendingApprovals: [] });

  return { ...MODELS, [APPROVAL.hostKey]: { ...model, sessions } };
};

const hoverRow = (store: ReturnType<typeof hoverStore>) =>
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
      <TooltipProvider>
        <NeedsYouHover hostKey={APPROVAL.hostKey} sessionId={APPROVAL.sessionId}>
          <button type="button">Review spike</button>
        </NeedsYouHover>
      </TooltipProvider>
    </AppProvider>
  );

test("07-4: a card answered while hovered stays closed when the next request arrives", async () => {
  const store = hoverStore();

  hoverRow(store);
  fireEvent.pointerEnter(page().getByText("Review spike"));
  await waitMs(450);
  const card = page().getByTestId("needs-you-hover");

  fireEvent.pointerEnter(card);
  // Answered from the card: the request resolves and the row is a plain row again.
  act(() => store.setState({ hostModels: answeredModels() }));
  expect(page().queryByTestId("needs-you-hover")).toBeNull();
  // The pointer has left; the session asks again.
  act(() => store.setState({ hostModels: MODELS }));
  await waitMs(200);

  expect(page().queryByTestId("needs-you-hover")).toBeNull();
});

test("07-4: a modal opening closes the card, and closing it doesn't bring the card back", async () => {
  hoverRow(hoverStore());
  fireEvent.pointerEnter(page().getByText("Review spike"));
  await waitMs(450);
  expect(page().queryByTestId("needs-you-hover")).not.toBeNull();

  const dialog = document.createElement("div");

  dialog.setAttribute("role", "dialog");
  dialog.dataset["state"] = "open";

  try {
    await act(async () => {
      document.body.append(dialog);
      await Promise.resolve();
    });
    await waitMs(200);
    expect(page().queryByTestId("needs-you-hover")).toBeNull();

    await act(async () => {
      dialog.remove();
      await Promise.resolve();
    });
    await waitMs(450);
    expect(page().queryByTestId("needs-you-hover")).toBeNull();
  } finally {
    dialog.remove();
  }
});

test("07-4: pressing the row shows no card, though its focus and Radix's delay follow", async () => {
  hoverRow(hoverStore());
  const row = page().getByText("Review spike");

  fireEvent.pointerEnter(row);
  fireEvent.pointerDown(row);
  fireEvent.focus(row);
  await waitMs(450);

  expect(page().queryByTestId("needs-you-hover")).toBeNull();
});
