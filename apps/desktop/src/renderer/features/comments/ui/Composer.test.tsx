import "../../../test/dom.testing.ts";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { pullDetail } from "../../../test/github.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { surfaceOf, surfaceStore, updateSurface } from "../../review/surface.ts";
import {
  clearComposers,
  type ComposerAnchor,
  commentsStore,
  composerOf,
  openComposer,
  patchComposer,
  setPullComments,
} from "../data/store.ts";
import { CommentsSync } from "./CommentsSync.tsx";
import { Composer } from "./Composer.tsx";

const PULL = "pull:acme/atlas#7";

const SESSION = "session:h1:s1";

const pullRef = { repo: { owner: "acme", name: "atlas" }, number: 7 };

type Added = Result<RequestOutput<"github.review.addThread">>;

const at = (end: number): ComposerAnchor => ({
  path: "src/serve.ts",
  side: "new",
  start: end,
  end,
  code: "serve()",
  turn: null,
});

let bridge: FakeBridge;

let answers: Array<(result: Added) => void> = [];

const answerNext = (ok: boolean) =>
  act(async () => {
    answers.shift()?.(
      ok
        ? { ok: true, value: { threadId: "T_1", reviewId: "R_1" } }
        : { ok: false, error: { code: "Unknown", message: "GitHub is offline" } }
    );
    await Promise.resolve();
  });

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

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

const showPull = (loaded: boolean, settled = true) =>
  act(() => {
    setPullComments(PULL, {
      pull: pullRef,
      pullId: "PR_7",
      commitOid: "head1",
      detail: loaded ? pullDetail() : null,
      settled,
    });
  });

const type = (text: string) =>
  fireEvent.change(screen.getByTestId("composer-text"), { target: { value: text } });

beforeEach(() => {
  answers = [];
  bridge = installFakeBridge();
  bridge.answerOk("github.pull.detail", pullDetail());
  bridge.answer(
    "github.review.addThread",
    () =>
      new Promise<Added>((resolve) => {
        answers.push(resolve);
      })
  );
});

afterEach(async () => {
  for (const answer of answers.splice(0))
    answer({ ok: true, value: { threadId: "T_1", reviewId: "R_1" } });
  await settle();
  cleanup();
  standInBridge(null);
  clearComposers();
  surfaceStore.setState({}, true);
  commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
});

test("lines selected elsewhere while writing move the composer there with its text", () => {
  openComposer(PULL, at(12));
  patchComposer(PULL, { text: "Why a second listener?" });
  openComposer(PULL, at(20));

  expect([composerOf(PULL)?.anchor.end, composerOf(PULL)?.text]).toEqual([
    20,
    "Why a second listener?",
  ]);
});

test("Esc while a comment is added keeps the composer, so a refusal shows in it", async () => {
  showPull(true);
  openComposer(PULL, at(12));
  mount(<Composer subjectKey={PULL} />);
  type("Why a second listener?");
  fireEvent.click(screen.getByTestId("composer-add"));
  fireEvent.keyDown(screen.getByTestId("composer-text"), { key: "Escape" });
  await answerNext(false);
  await settle();

  expect(screen.getByTestId("comment-composer")).not.toBeNull();
  expect(screen.getByText("GitHub is offline")).not.toBeNull();
});

test("text typed while a comment is added doesn't stay behind to be added again", async () => {
  showPull(true);
  openComposer(PULL, at(12));
  mount(<Composer subjectKey={PULL} />);
  type("Why a second listener?");
  fireEvent.click(screen.getByTestId("composer-add"));
  type("Why a second listener? And a third?");
  await answerNext(true);
  await settle();

  expect(composerOf(PULL)).toBeUndefined();
  expect(bridge.sent("github.review.addThread").map((t) => t.body)).toEqual([
    "Why a second listener?",
  ]);
});

test("the diff clearing its selection under a written comment tints the composer's lines again", () => {
  updateSurface(SESSION, { selection: { ...at(12), turn: null } });
  mount(
    <CommentsSync
      subject={{ kind: "session", hostKey: "h1", sessionId: SessionId.make("s1") }}
      checkout={null}
    />
  );
  act(() => {
    openComposer(SESSION, at(12), { text: "Flip these" });
  });
  act(() => updateSurface(SESSION, { selection: null }));

  expect(surfaceOf(SESSION).selection).toMatchObject({ path: "src/serve.ts", start: 12, end: 12 });
  expect(composerOf(SESSION)?.text).toBe("Flip these");
});

test("a pull request GitHub couldn't load says so in the composer and offers nothing to add", () => {
  showPull(false, true);
  openComposer(PULL, at(12));
  mount(<Composer subjectKey={PULL} />);
  type("Why a second listener?");

  expect(screen.getByTestId("composer-add").hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("The pull request didn’t load")).not.toBeNull();
});

test("while its comment is on its way the composer says so, and nothing in it can be pressed again", async () => {
  showPull(true);
  openComposer(PULL, at(12));
  mount(<Composer subjectKey={PULL} />);
  type("Why a second listener?");
  fireEvent.click(screen.getByTestId("composer-add"));
  await settle();

  expect(screen.getByTestId("composer-note").textContent).toBe("Sending…");
  expect(screen.getByTestId("composer-add").hasAttribute("disabled")).toBe(true);
});

test("a comment whose request throws stays in its composer with why, instead of sending forever", async () => {
  bridge.answer("github.review.addThread", () => Promise.reject(new Error("the bridge closed")));
  showPull(true);
  openComposer(PULL, at(12));
  mount(<Composer subjectKey={PULL} />);
  type("Why a second listener?");
  fireEvent.click(screen.getByTestId("composer-add"));
  await settle();

  expect(screen.getByText("the bridge closed")).not.toBeNull();
  expect(screen.getByTestId("composer-add").hasAttribute("disabled")).toBe(false);
});
