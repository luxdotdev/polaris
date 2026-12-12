import "../../../test/dom.testing.ts";
import { Claim, SessionId } from "@polaris/protocol";
import { dismissToast, Toaster } from "@polaris/ui";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { installConstellationClient, ipcConstellationClient } from "../../constellation/client.ts";
import { claimReviews } from "../../constellation/ui/claimReview.ts";
import { attempt, b1Claim } from "../../constellation/preview/graph.ts";
import { C1 } from "../../sessions/preview/fixtures.ts";
import type { WorkerAttempt } from "../../sessions/source.ts";
import type { AttemptData } from "../../constellation/model/index.ts";
import { asPlain } from "../../../store/plain.ts";
import {
  type Harness,
  hostOf,
  mount,
  setUp,
  settle,
  tearDown,
} from "../checkout/harness.testing.tsx";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { WorkerPrimary } from "./WorkerAction.tsx";

type Answer = Result<RequestOutput<"constellation.review">>;

const LANDED: Answer = {
  ok: true,
  value: {
    summary: "",
    next: "",
    revision: 3,
    sequence: null,
    constellation: null,
    projections: [],
    proposals: [],
  },
};

const REFUSED_MERGE: Answer = {
  ok: false,
  error: {
    code: "ConstellationRejected",
    message: "refused",
    findings: [{ code: "E-MERGE-CONFLICT", message: "Refused.", fix: "Agent-facing fix" }],
  },
};

const SUBJECT = { kind: "session", hostKey: "h-local", sessionId: SessionId.make("b1") } as const;

const B1 = asPlain(attempt({ taskId: "B1", state: "review", minutes: 40, claim: b1Claim }));

/** B1 claimed again at a new head, as the Lead's Host folds an amendment. */
const AMENDED = attempt({
  taskId: "B1",
  state: "review",
  minutes: 40,
  claim: new Claim({
    branch: b1Claim.branch,
    head: "9a8b7c6d5e4f",
    commits: b1Claim.commits,
    receipts: b1Claim.receipts,
    notDone: b1Claim.notDone,
    followups: b1Claim.followups,
    questions: b1Claim.questions,
    outsideArea: b1Claim.outsideArea,
    decisions: b1Claim.decisions,
    summary: b1Claim.summary,
  }),
});

const workerOf = (live: AttemptData): WorkerAttempt => {
  const { constellation } = C1;
  const task = constellation.tasks.find((t) => t.id === live.taskId);

  if (task === undefined) throw new Error("B1 is not in C1");

  return {
    view: {
      ...C1,
      constellation,
      sequence: 0,
      proposals: [],
      handovers: [],
      digests: [],
      notifications: new Map(),
      progress: new Map(),
      messages: [],
    },
    leadHostKey: "h-local",
    task,
    attempt: live,
  };
};

let h: Harness;

let held: Array<(answer: Answer) => void>;

beforeEach(() => {
  claimReviews.clear();
  installConstellationClient(ipcConstellationClient);
  h = setUp();
  held = [];
  h.app.setState({ hosts: [hostOf("h-local", "Studio")] });
  h.bridge.answer("constellation.review", () => new Promise((resolve) => held.push(resolve)));
});

afterEach(() => {
  tearDown();
  claimReviews.clear();

  // Sonner keeps toasts across files and numbers them from 1: none of ours may greet the next file.
  for (let id = 1; id <= 500; id++) dismissToast(id);
});

/** The Attempt as the Lead's Host reports it now; `amend` stands in for a later fold. */
const live = createStore<{ readonly attempt: AttemptData; readonly shown: boolean }>(() => ({
  attempt: B1,
  shown: true,
}));

const Live = () => {
  const current = useStore(live, (s) => s.attempt);
  const shown = useStore(live, (s) => s.shown);

  return shown ? <WorkerPrimary subject={SUBJECT} worker={workerOf(current)} /> : null;
};

const show = async (first: AttemptData) => {
  live.setState({ attempt: first, shown: true });
  await mount(
    h.app,
    <>
      <Toaster />
      <Live />
    </>
  );

  return (next: AttemptData) =>
    act(() => {
      live.setState({ attempt: next });
    });
};

const reviews = () => h.bridge.sent("constellation.review");

const answer = async (result: Answer) => {
  await act(async () => {
    held.shift()?.(result);
    await settle();
  });
};

const approveButton = () => screen.getByTestId("worker-approve-primary");

test("a Claim in review whose lead's host isn't listed says why there is no action", async () => {
  h.app.setState({ hosts: [] });
  await show(B1);

  expect(screen.getByTestId("worker-review-action").textContent).toContain(
    "The lead's host isn't connected"
  );
});

test("an Approve the review store already has in flight (from the row or the card) isn't sent again", async () => {
  void claimReviews.submit(B1.id, "approve", b1Claim.head, () => new Promise(() => undefined));
  await show(B1);

  act(() => {
    fireEvent.click(approveButton());
  });
  await settle();

  expect(reviews()).toEqual([]);
  expect(approveButton().hasAttribute("disabled")).toBe(true);
});

test("a request that throws gives the controls back instead of leaving them dimmed", async () => {
  h.bridge.answer("constellation.review", () => Promise.reject(new Error("the bridge closed")));
  await show(B1);

  act(() => {
    fireEvent.click(approveButton());
  });
  await settle();

  expect(approveButton().hasAttribute("disabled")).toBe(false);
  expect(await screen.findByText("the bridge closed")).not.toBeNull();
});

test("an amended Claim approved since doesn't read as approved beside the old head", async () => {
  const rerender = await show(B1);

  rerender({ ...asPlain(AMENDED), approvedByUserAt: "2026-12-11T10:00:00.000Z" });

  expect(screen.getByTestId("worker-claim-amended")).not.toBeNull();
  expect(approveButton().textContent).toBe("Approve");
  expect(approveButton().hasAttribute("disabled")).toBe(true);
});

test("the refusal toast's Approve does nothing once the Claim was amended", async () => {
  const rerender = await show(B1);

  act(() => {
    fireEvent.pointerDown(screen.getByLabelText("More review options"), {
      button: 0,
      pointerType: "mouse",
    });
  });
  act(() => {
    fireEvent.click(screen.getByTestId("worker-merge"));
  });
  await answer(REFUSED_MERGE);

  rerender(asPlain(AMENDED));

  const toast = (await screen.findByText("Couldn't accept B1")).closest("li");

  act(() => {
    if (toast !== null) fireEvent.click(within(toast).getByRole("button", { name: "Approve" }));
  });
  await answer(LANDED);

  expect(reviews().map((r) => r.action._tag)).toEqual(["Accept"]);
});

const refuseMerge = async () => {
  act(() => {
    fireEvent.pointerDown(screen.getByLabelText("More review options"), {
      button: 0,
      pointerType: "mouse",
    });
  });
  act(() => {
    fireEvent.click(screen.getByTestId("worker-merge"));
  });
  await answer(REFUSED_MERGE);
};

test("the refusal toast's Approve sends nothing once the worker's Review has closed", async () => {
  await show(B1);
  await refuseMerge();

  act(() => {
    live.setState({ shown: false });
  });

  const toast = (await screen.findByText("Couldn't accept B1")).closest("li");

  act(() => {
    if (toast !== null) fireEvent.click(within(toast).getByRole("button", { name: "Approve" }));
  });
  await answer(LANDED);

  expect(reviews().map((r) => r.action._tag)).toEqual(["Accept"]);
});

test("a working Attempt says Working and offers no review action; a settled one shows neither", async () => {
  const rerender = await show(asPlain(attempt({ taskId: "B1", state: "working", minutes: 5 })));

  expect(screen.getByTestId("worker-state").textContent).toBe("Working");
  expect(screen.queryByTestId("worker-review-action")).toBeNull();

  rerender(asPlain(attempt({ taskId: "B1", state: "accepted", minutes: 50, claim: b1Claim })));

  expect(screen.queryByTestId("worker-state")).toBeNull();
  expect(screen.queryByTestId("worker-review-action")).toBeNull();
});

test("an Attempt that claims while its Review is open offers Approve on the new Claim, not an amendment", async () => {
  const rerender = await show(asPlain(attempt({ taskId: "B1", state: "working", minutes: 5 })));

  rerender(B1);

  expect(screen.queryByTestId("worker-claim-amended")).toBeNull();
  expect(approveButton().hasAttribute("disabled")).toBe(false);
});
