import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Result } from "../../../../shared/api.ts";
import type { PullDetailView } from "../../../../shared/github.ts";
import type { PullSubject } from "../../../routes/review.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { pullDetail } from "../../../test/github.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { reviewedStore } from "../../review/data/reviewedStore.ts";
import { commentsStore, setPullComments } from "../data/store.ts";
import { clearSubmitFlows } from "../data/submit.ts";
import { SubmitReviewAction } from "./SubmitReview.tsx";

const KEY = "pull:acme/atlas#7";

const pullRef = { repo: { owner: "acme", name: "atlas" }, number: 7 };

const subject: PullSubject = {
  kind: "pull",
  // SAFETY: the action reads only the repo and number of its subject's pull request.
  pull: pullRef as PullSubject["pull"],
};

const PENDING = { id: "R1", commitOid: "head1", comments: 1 };

let bridge: FakeBridge;

const show = (detail: PullDetailView | null, settled = true) =>
  act(() =>
    setPullComments(KEY, { pull: pullRef, pullId: "PR_7", commitOid: "head1", detail, settled })
  );

/** A request that answers `value`, or a refusal, only when the test says so. */
const held = <A,>(value: A) => {
  let answer: (ok: boolean) => void = () => undefined;

  const reply = new Promise<boolean>((resolve) => {
    answer = resolve;
  });

  return {
    reply: async (): Promise<Result<A>> =>
      (await reply)
        ? { ok: true, value }
        : { ok: false, error: { code: "Unknown", message: "GitHub is offline" } },
    answer: (ok: boolean) => act(async () => answer(ok)),
  };
};

const settle = () => act(async () => await Promise.resolve());

const mount = () =>
  render(
    <TooltipProvider>
      <SubmitReviewAction subject={subject} checkout={null} />
    </TooltipProvider>
  );

const open = () => fireEvent.click(screen.getByTestId("submit-review-open"));

const sendButton = () => screen.getByTestId("submit-review-send");

const dialogShown = () => screen.queryByTestId("submit-review") !== null;

beforeEach(() => {
  bridge = installFakeBridge();
  bridge.answerOk("github.pull.detail", pullDetail({ pendingReview: PENDING }));
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearSubmitFlows();
  reviewedStore.setState({ reviews: {} });
  commentsStore.setState({ pulls: {}, sessions: {}, batches: {}, summaries: {} });
});

test("a refused discard keeps the popover open and says why, with the pending comments still there", async () => {
  const discard = held(null);

  bridge.answer("github.review.discard", discard.reply);
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  fireEvent.click(screen.getByRole("button", { name: "Discard them" }));
  await discard.answer(false);
  await settle();

  expect(dialogShown()).toBe(true);
  expect(screen.getByText("GitHub is offline")).not.toBeNull();
});

test("while a discard is in flight, Submit and ⌘↵ send nothing", async () => {
  const discard = held(null);

  bridge.answer("github.review.discard", discard.reply);
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  fireEvent.click(screen.getByRole("button", { name: "Discard them" }));

  expect(sendButton().hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Summary"), { key: "Enter", metaKey: true });
  fireEvent.click(sendButton());
  await discard.answer(true);
  await settle();

  expect(bridge.sent("github.review.submit")).toEqual([]);
});

test("a choice the refreshed detail blocks can't be submitted, and says why", async () => {
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));
  show(pullDetail({ pendingReview: PENDING, viewerCanApprove: false }));

  expect(sendButton().hasAttribute("disabled")).toBe(true);
  expect(sendButton().getAttribute("title")).toBe("You can’t approve this pull request");
  fireEvent.keyDown(screen.getByLabelText("Summary"), { key: "Enter", metaKey: true });
  await settle();

  expect(bridge.sent("github.review.submit")).toEqual([]);
});

test("a pull request GitHub couldn't load says so on the button, unlike one still loading", () => {
  show(null, false);
  mount();

  expect(screen.getByTestId("submit-review-open").getAttribute("title")).toBe(
    "Loading the pull request"
  );

  show(null, true);

  expect(screen.getByTestId("submit-review-open").getAttribute("title")).toBe(
    "The pull request didn’t load"
  );
});

test("a pull request merged elsewhere while the form is open leaves no form to submit", async () => {
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  show(pullDetail({ pendingReview: PENDING, state: "merged" }));

  expect(screen.queryByTestId("submit-review-send")).toBeNull();
  expect(screen.getByText("This pull request is merged")).not.toBeNull();
  await settle();
});

test("a submit outlives its popover: reopened, it still shows the submit in flight", async () => {
  const submit = held({ commitOid: "head1", at: null });

  bridge.answer("github.review.submit", submit.reply);
  show(pullDetail({ pendingReview: PENDING }));
  const first = mount();

  open();
  fireEvent.click(sendButton());
  first.unmount();
  mount();
  open();

  expect(sendButton().hasAttribute("disabled")).toBe(true);
  await submit.answer(true);
  await settle();

  expect(dialogShown()).toBe(false);
});

test("a pull request whose detail goes while a discard is out keeps the popover open on that discard", async () => {
  const discard = held(null);

  bridge.answer("github.review.discard", discard.reply);
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  fireEvent.click(screen.getByRole("button", { name: "Discard them" }));
  show(null, true);

  expect(screen.getByTestId("submit-review-busy").textContent).toBe(
    "Discarding your pending review…"
  );

  await discard.answer(false);
  await settle();

  expect(screen.getByTestId("submit-review-gone").textContent).toBe("The pull request didn’t load");
});

test("a submit whose request throws gives the form back with why, instead of sending forever", async () => {
  bridge.answer("github.review.submit", () => Promise.reject(new Error("the bridge closed")));
  show(pullDetail({ pendingReview: PENDING }));
  mount();
  open();
  fireEvent.change(screen.getByLabelText("Summary"), { target: { value: "Looks right" } });
  fireEvent.click(sendButton());
  await settle();
  await settle();

  expect(screen.getByText("the bridge closed")).not.toBeNull();
  expect(sendButton().hasAttribute("disabled")).toBe(false);
});
