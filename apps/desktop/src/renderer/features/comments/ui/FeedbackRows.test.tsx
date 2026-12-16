import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { clearFeedbackActions } from "../data/feedbackActions.ts";
import { sendNow } from "../data/actions.ts";
import {
  batchOf,
  clearComposers,
  commentsStore,
  openComposer,
  setBatch,
  setSessionComments,
} from "../data/store.ts";
import type { Draft } from "../model/feedback.ts";
import { FeedbackCard } from "./FeedbackCard.tsx";
import { Composer } from "./Composer.tsx";
import { DraftRow } from "./FeedbackRows.tsx";

const KEY = "session:h1:s1";

type Dispatched = Result<RequestOutput<"dispatch">>;

const draft = (id: string, note = `${id} note`): Draft => ({
  id,
  path: "src/serve.ts",
  lines: { start: 4, end: 4, side: "new" },
  code: "serve()",
  note,
  findingId: null,
});

let bridge: FakeBridge;

/** Each dispatch waits until the test answers it, in order. */
let answers: Array<(result: Dispatched) => void> = [];

const answerNext = (ok: boolean) =>
  act(async () => {
    answers.shift()?.(
      ok
        ? { ok: true, value: { sequence: null } }
        : { ok: false, error: { code: "CommandRejected", message: "The Host is offline" } }
    );
    await Promise.resolve();
  });

const settle = () => act(async () => await Promise.resolve());

const mount = (children: ReactNode) => {
  const store = createStore<AppState>(() => initialState);

  return render(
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

const addComments = () =>
  bridge.sent("dispatch").filter((input) => Predicate.isTagged(input.command, "AddComment")).length;

beforeEach(() => {
  answers = [];
  bridge = installFakeBridge();
  bridge.answer(
    "dispatch",
    () =>
      new Promise<Dispatched>((resolve) => {
        answers.push(resolve);
      })
  );
  setSessionComments(KEY, {
    hostKey: "h1",
    sessionId: "s1",
    nextTurn: 3,
    sent: [],
    shared: true,
    latestTurnId: "t2",
  });
});

afterEach(async () => {
  for (const answer of answers.splice(0)) answer({ ok: true, value: { sequence: null } });
  await settle();
  cleanup();
  standInBridge(null);
  clearFeedbackActions();
  clearComposers();
  commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
});

test("a draft row's Comment clicked twice before the Host answers posts one Comment", async () => {
  setBatch(KEY, { message: "", comments: [draft("d1")] });
  mount(<DraftRow subjectKey={KEY} draftId="d1" />);
  const comment = screen.getByRole("button", { name: "Comment" });

  fireEvent.click(comment);
  fireEvent.click(comment);
  await settle();

  expect(addComments()).toBe(1);
});

test("a draft row posting can't be removed, so a refusal still has its row to show on", async () => {
  setBatch(KEY, { message: "", comments: [draft("d1")] });
  mount(<DraftRow subjectKey={KEY} draftId="d1" />);
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  await settle();

  expect(screen.getByRole("button", { name: "Remove" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await answerNext(false);
  await settle();

  expect(batchOf(KEY).comments.map((c) => c.id)).toEqual(["d1"]);
  expect(screen.getByText(/The Host is offline/)).not.toBeNull();
});

test("a failed send's error doesn't come back on a batch emptied and filled again", async () => {
  setBatch(KEY, { message: "", comments: [draft("d1")] });
  mount(<FeedbackCard subjectKey={KEY} />);
  fireEvent.click(screen.getByTestId("feedback-send"));
  await answerNext(false);
  await settle();

  expect(screen.getByText(/The Host is offline/)).not.toBeNull();

  act(() => setBatch(KEY, { message: "", comments: [] }));
  act(() => setBatch(KEY, { message: "", comments: [draft("d2")] }));

  expect(screen.queryByText(/The Host is offline/)).toBeNull();
});

test("a send in flight outlives the card: remounted, it still can't send the batch again", async () => {
  setBatch(KEY, { message: "keep going", comments: [draft("d1")] });
  const first = mount(<FeedbackCard subjectKey={KEY} />);

  fireEvent.click(screen.getByTestId("feedback-send"));
  first.unmount();
  mount(<FeedbackCard subjectKey={KEY} />);

  expect(screen.getByTestId("feedback-send").hasAttribute("disabled")).toBe(true);
});

test("while Send now is on its way the card can't send, so nothing goes twice or fails as empty", async () => {
  setBatch(KEY, { message: "", comments: [draft("d1")] });
  openComposer(
    KEY,
    { path: "src/serve.ts", side: "new", start: 9, end: 9, code: "go()" },
    { text: "and log it" }
  );
  mount(<FeedbackCard subjectKey={KEY} />);

  await act(async () => {
    void sendNow(KEY);
    await Promise.resolve();
  });

  expect(screen.getByTestId("feedback-send").hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByTestId("feedback-send"));
  await settle();

  expect(screen.queryByText("Nothing to send")).toBeNull();
  expect(bridge.sent("dispatch")).toHaveLength(1);
});

test("while the card's send is on its way a comment can still join the batch, but Send now waits", async () => {
  setBatch(KEY, { message: "", comments: [draft("d1")] });
  mount(
    <>
      <FeedbackCard subjectKey={KEY} />
      <Composer subjectKey={KEY} />
    </>
  );
  fireEvent.click(screen.getByTestId("feedback-send"));
  await settle();
  act(() =>
    openComposer(
      KEY,
      { path: "src/serve.ts", side: "new", start: 9, end: 9, code: "go()" },
      { text: "and log it" }
    )
  );

  expect(screen.getByTestId("composer-note").textContent).toBe("Your feedback is on its way");
  expect(screen.getByRole("button", { name: "Send now" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByTestId("composer-add").hasAttribute("disabled")).toBe(false);

  await answerNext(true);

  expect(screen.getByRole("button", { name: "Send now" }).hasAttribute("disabled")).toBe(false);
});
