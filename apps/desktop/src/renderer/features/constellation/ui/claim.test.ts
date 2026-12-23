import { afterEach, describe, expect, test } from "bun:test";
import { ReviewAction } from "@polaris/protocol";
import { dismissToast, tidyEntries } from "@polaris/ui";
import {
  installConstellationClient,
  ipcConstellationClient,
  type Outcome,
  type ReviewInput,
} from "../client.ts";
import { merged } from "../model/fold.ts";
import { buildRail, plainFacts, type TaskRow } from "../model/index.ts";
import { c1Record, handedUpAttempts } from "../preview/graph.ts";
import { Option } from "effect";
import { approveClaim, placeOf, runReviewClaim } from "./claimActions.ts";
import {
  ClaimCardView,
  type ClaimCardViewInput,
  claimCardViewOf,
  claimReviews,
} from "./claimReview.ts";
import { type MenuActions, menuEntries } from "./menu.tsx";

const APPROVED = "2026-10-01T12:00:00Z";

// The review store lives for the whole run: an Approve taken here mustn't greet the next file.
afterEach(() => {
  claimReviews.clear();
  installConstellationClient(ipcConstellationClient);
  dismissToast();
});

const handed = (approved: boolean) =>
  c1Record({
    attempts: handedUpAttempts().map((a) =>
      a.taskId === "B1" && approved ? merged(a, { approvedByUserAt: APPROVED }) : a
    ),
  });

const b1Row = (approved: boolean) => {
  const row = buildRail(handed(approved), plainFacts()).rows.find(
    (r): r is TaskRow => r.kind === "task" && r.task.id === "B1"
  );

  if (row?.attempt == null) throw new Error("B1 has a Claim in review");

  return row;
};

const noop: MenuActions = {
  onReview: () => undefined,
  onApprove: () => undefined,
  onFocus: () => undefined,
  onOpenInReview: () => undefined,
  onMessageLead: () => undefined,
};

const labels = (row: TaskRow) =>
  tidyEntries(menuEntries(row, noop)).map((e) =>
    e.kind === "item" || e.kind === "sub" ? e.label : e.kind === "label" ? `(${e.text})` : "—"
  );

describe("a handed-up Claim", () => {
  // The card's mode for an Attempt with nothing in flight, as ClaimCard renders it.
  const cardMode = (attempt: NonNullable<TaskRow["attempt"]>, input: Partial<ClaimCardViewInput>) =>
    ClaimCardView.$match(
      claimCardViewOf(claimReviews.get("att:never-reviewed"), {
        attemptState: attempt.state,
        claimHead: attempt.claim!.head,
        approvedByUser: attempt.approvedByUserAt != null,
        handed: false,
        paused: false,
        requestedMode: null,
        ...input,
      }),
      { Reading: () => null, ReviewForm: ({ mode }) => mode }
    );

  test("the card opens on Approve until the user approves", () => {
    const attempt = b1Row(false).attempt!;

    expect(cardMode(attempt, { handed: true })).toBe("approve");
    expect(cardMode(attempt, { handed: true, requestedMode: "accept" })).toBe("accept");
    expect(cardMode(attempt, { handed: true, approvedByUser: true })).toBeNull();
  });

  test("a paused Constellation's Claim still opens on Send back; the Lead's own stays closed", () => {
    const attempt = b1Row(false).attempt!;

    expect(cardMode(attempt, { paused: true })).toBe("send-back");
    expect(cardMode(attempt, {})).toBeNull();
    expect(
      cardMode(attempt, { attemptState: "accepted", handed: true, requestedMode: "approve" })
    ).toBeNull();
  });

  test("its row menu leads with Approve, which reaches the Lead", () => {
    const row = b1Row(false);
    const approved: Array<string> = [];

    expect(labels(row).slice(0, 3)).toEqual(["Approve", "Accept…", "Send back…"]);

    const first = menuEntries(row, { ...noop, onApprove: (r) => approved.push(r.task.id) })[0];

    if (first !== null && first !== false && first?.kind === "item") first.onSelect();
    expect(approved).toEqual(["B1"]);
  });

  test("once approved, the menu says so and keeps Accept and Send back", () => {
    expect(labels(b1Row(true)).slice(0, 3)).toEqual([
      "(You approved · the lead merges)",
      "Accept…",
      "Send back…",
    ]);
  });
});

describe("Approve from the tab", () => {
  const sent: Array<ReviewInput> = [];

  const answer = (outcome: Outcome) => {
    sent.length = 0;
    const refuse = () => Promise.resolve<Outcome>({ ok: false, message: "", fix: null });

    installConstellationClient({
      review: (_host, input) => {
        sent.push(input);

        return Promise.resolve(outcome);
      },
      dispatch: refuse,
      answer: refuse,
      message: refuse,
      setState: refuse,
      loop: refuse,
      note: refuse,
      startWorker: refuse,
    });
  };

  test("sends Approve on the Claim's Attempt and revision to the Lead's Host", async () => {
    answer({ ok: true, summary: "approved" });
    const record = handed(false);
    const attempt = b1Row(false).attempt!;

    expect(await approveClaim("local", record, attempt, placeOf(attempt, null))).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      constellationId: record.constellation.id,
      attemptId: attempt.id,
      revision: attempt.revision,
    });
    expect(sent[0]?.action).toEqual(ReviewAction.cases.Approve.make({}));
  });

  test("an Accept refused for an unmerged head comes back worded, with Approve offered", async () => {
    answer({
      ok: false,
      message: "The claimed head has not been merged into the Lead's branch. Fetch the branch…",
      fix: null,
      findings: [
        {
          code: "E-GIT",
          message: "The claimed head has not been merged into the Lead's branch",
          fix: "Fetch the branch, check the working tree, and retry.",
        },
      ],
    });
    const attempt = b1Row(false).attempt!;

    const copy = await runReviewClaim(
      "local",
      {
        constellationId: handed(false).constellation.id,
        attemptId: attempt.id,
        revision: attempt.revision,
        action: ReviewAction.cases.Accept.make({ mergedHead: attempt.claim!.head, receipts: [] }),
      },
      placeOf(attempt, "main")
    );

    expect(copy).toEqual(
      Option.some({
        message: `Merge ${attempt.branch} at ${attempt.claim!.head.slice(0, 7)} into main first, or approve and let the lead merge.`,
        offerApprove: true,
      })
    );
  });
});
