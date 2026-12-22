import "../../../../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  Actor,
  Comment,
  CommentAnchor,
  CommentId,
  PersonId,
  ShareId,
  TurnId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Predicate } from "effect";
import type { ReactNode } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../../shared/api.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { seq, session, sessionId, turnWith } from "../../../../store/fixtures.testing.ts";
import type { SessionModel } from "../../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import {
  clearCommentDrafts,
  commentDraftOf,
  type DraftAnchor,
  editCommentDraft,
  openCommentDraft,
} from "../../data/session.ts";
import { LineThreadCard } from "./lines.tsx";
import { SendComments } from "./send.tsx";
import { MessageComments } from "./transcript.tsx";
import { lineThreads } from "../../model/session.ts";

const HOST = "h1";

const OWNER = Actor.cases.Client.make({});

const bob = Actor.cases.Teammate.make({
  shareId: ShareId.make("share-bob"),
  personId: PersonId.make("person-bob"),
  name: "Bob",
});

const first = TurnId.make("t1");

const second = TurnId.make("t2");

type Dispatched = Result<RequestOutput<"dispatch">>;

const onMessage = (id: string, sent: TurnId | null) =>
  new Comment({
    id: CommentId.make(id),
    sessionId,
    anchor: CommentAnchor.cases.MessageText.make({
      turnId: first,
      messageId: "m1",
      start: 0,
      end: 9,
      quote: "flip them",
    }),
    body: `${id} body`,
    author: bob,
    createdAt: "2026-11-16T10:00:00.000Z",
    sentInTurnId: sent,
  });

const onLines = (id: string) =>
  new Comment({
    id: CommentId.make(id),
    sessionId,
    anchor: CommentAnchor.cases.DiffLines.make({
      turnId: first,
      path: "src/parse.ts",
      side: "new",
      start: 3,
      end: 5,
      code: "const x = 1;",
    }),
    body: `${id} body`,
    author: bob,
    createdAt: "2026-11-16T10:00:00.000Z",
    sentInTurnId: null,
  });

const model = (comments: ReadonlyArray<Comment>): SessionModel => ({
  sequence: seq(1),
  synchronized: true,
  session,
  turns: [OWNER, bob].map((actor, index) => ({
    turn: turnWith({ id: TurnId.make(`t${index + 1}`), index, actor, userTurnNumber: index + 1 }),
    items: [],
    live: new Map(),
    subagents: [],
  })),
  pendingApprovals: [],
  comments,
});

let app: StoreApi<AppState>;

const showComments = (comments: ReadonlyArray<Comment>) =>
  act(() => app.setState({ sessions: { [sessionKey(HOST, sessionId)]: model(comments) } }));

const mount = (comments: ReadonlyArray<Comment>, children: ReactNode) => {
  app = createStore<AppState>(() => ({
    ...initialState,
    sessions: { [sessionKey(HOST, sessionId)]: model(comments) },
  }));

  return render(
    <AppProvider
      value={{
        connection: {
          store: app,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );
};

const onLine = (end: number): DraftAnchor => ({
  kind: "lines",
  turnId: "t2",
  path: "src/parse.ts",
  side: "new",
  start: end,
  end,
  code: "const x = 1;",
});

const onTheMessage: DraftAnchor = {
  kind: "message",
  turnId: "t1",
  messageId: "m1",
  start: 0,
  end: 9,
  quote: "flip them",
};

let bridge: FakeBridge;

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

const dispatched = (tag: "AddComment" | "SendFeedback") =>
  bridge.sent("dispatch").filter((input) => Predicate.isTagged(input.command, tag)).length;

const where = { hostKey: HOST, sessionId };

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
});

afterEach(async () => {
  for (const answer of answers.splice(0)) answer({ ok: true, value: { sequence: null } });
  await settle();
  cleanup();
  standInBridge(null);
  clearCommentDrafts();
});

test("text typed while a Comment posts doesn't re-enable Comment, so it posts once", async () => {
  mount([], <MessageComments {...where} messageId="m1" />);
  act(() => {
    openCommentDraft(HOST, sessionId, onTheMessage);
  });
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Flip them back" } });
  fireEvent.click(screen.getByTestId("comment-post"));
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Flip them back!" } });
  fireEvent.click(screen.getByTestId("comment-post"));
  await settle();

  expect(dispatched("AddComment")).toBe(1);
});

test("Esc while a Comment posts keeps the draft, so a refusal shows on it", async () => {
  mount([], <MessageComments {...where} messageId="m1" />);
  act(() => {
    openCommentDraft(HOST, sessionId, onTheMessage);
  });
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Flip them back" } });
  fireEvent.click(screen.getByTestId("comment-post"));
  fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Escape" });
  await answerNext(false);
  await settle();

  expect(screen.getByTestId("comment-draft")).not.toBeNull();
  expect(screen.getByText(/The Host is offline/)).not.toBeNull();
});

test("Comment on another line moves the draft there with its text", () => {
  openCommentDraft(HOST, sessionId, onLine(4));
  editCommentDraft(HOST, sessionId, "Why twice?");
  openCommentDraft(HOST, sessionId, onLine(9));

  expect([commentDraftOf(HOST, sessionId)?.anchor, commentDraftOf(HOST, sessionId)?.text]).toEqual([
    onLine(9),
    "Why twice?",
  ]);
});

test("Comment on another line while a draft posts leaves the posting draft where it is", async () => {
  mount([], <MessageComments {...where} messageId="m1" />);
  act(() => {
    openCommentDraft(HOST, sessionId, onTheMessage);
  });
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Flip them back" } });
  fireEvent.click(screen.getByTestId("comment-post"));
  act(() => {
    openCommentDraft(HOST, sessionId, onLine(9));
  });

  expect(commentDraftOf(HOST, sessionId)?.anchor).toEqual(onTheMessage);
  await answerNext(true);
  await settle();

  expect(commentDraftOf(HOST, sessionId)).toBeUndefined();
});

test("the comments fold closes on a click while a draft is open on the message", () => {
  mount([onMessage("c1", second)], <MessageComments {...where} messageId="m1" />);
  act(() => {
    openCommentDraft(HOST, sessionId, onTheMessage);
  });
  const fold = screen.getByRole("button", { expanded: true });

  fireEvent.click(fold);

  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByTestId("comment-draft")).not.toBeNull();
});

test("a refused send's error goes once the Comments it tried were sent from elsewhere", async () => {
  mount([onMessage("c1", null)], <SendComments {...where} />);
  fireEvent.click(screen.getByTestId("send-comments-turn"));
  await answerNext(false);
  await settle();

  expect(screen.getByText(/The Host is offline/)).not.toBeNull();
  showComments([onMessage("c1", second), onMessage("c2", null)]);

  expect(screen.queryByText(/The Host is offline/)).toBeNull();
  expect(dispatched("SendFeedback")).toBe(1);
});

test("a refused reply's error goes once a reply to the same thread lands from another field", async () => {
  const thread = lineThreads([onLines("c1")])[0]!;

  mount(
    [onLines("c1")],
    <>
      <LineThreadCard {...where} thread={thread} />
      <LineThreadCard {...where} thread={thread} />
    </>
  );
  const [one, two] = screen.getAllByLabelText("Reply");

  fireEvent.change(one!, { target: { value: "Agreed" } });
  fireEvent.keyDown(one!, { key: "Enter" });
  await answerNext(false);
  await settle();

  expect(screen.getAllByText(/The Host is offline/).length).toBeGreaterThan(0);
  fireEvent.change(two!, { target: { value: "Agreed" } });
  fireEvent.keyDown(two!, { key: "Enter" });
  await answerNext(true);
  await settle();

  expect(screen.queryByText(/The Host is offline/)).toBeNull();
});

test("a Comment whose request throws gives the draft back with why, instead of posting forever", async () => {
  bridge.answer("dispatch", () => Promise.reject(new Error("the bridge closed")));
  mount([], <MessageComments {...where} messageId="m1" />);
  act(() => {
    openCommentDraft(HOST, sessionId, onTheMessage);
  });
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Flip them back" } });
  fireEvent.click(screen.getByTestId("comment-post"));
  await settle();
  await settle();

  expect(screen.getByText("the bridge closed")).not.toBeNull();
  expect(screen.getByTestId("comment-post").hasAttribute("disabled")).toBe(false);
});

test("a refused reply's error goes once someone else's reply to that thread arrives in the session's feed", async () => {
  const thread = lineThreads([onLines("c1")])[0]!;

  mount([onLines("c1")], <LineThreadCard {...where} thread={thread} />);
  fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Agreed" } });
  fireEvent.keyDown(screen.getByLabelText("Reply"), { key: "Enter" });
  await answerNext(false);
  await settle();

  expect(screen.getByText(/The Host is offline/)).not.toBeNull();

  const replied = lineThreads([onLines("c1"), onLines("c2")])[0]!;

  cleanup();
  mount([onLines("c1"), onLines("c2")], <LineThreadCard {...where} thread={replied} />);

  expect(screen.queryByText(/The Host is offline/)).toBeNull();
});

test("editing a refused reply takes its error away", async () => {
  const thread = lineThreads([onLines("c1")])[0]!;

  mount([onLines("c1")], <LineThreadCard {...where} thread={thread} />);
  fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Agreed" } });
  fireEvent.keyDown(screen.getByLabelText("Reply"), { key: "Enter" });
  await answerNext(false);
  await settle();
  expect(screen.getByText(/The Host is offline/)).not.toBeNull();
  fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Agreed, mostly" } });

  expect(screen.queryByText(/The Host is offline/)).toBeNull();
});
