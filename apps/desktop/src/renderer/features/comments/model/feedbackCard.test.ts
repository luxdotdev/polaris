import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { Draft, DraftBatch } from "./feedback.ts";
import { type BatchRefusal, feedbackCardOf, FeedbackCardView } from "./feedbackCard.ts";

const draft = (id: string): Draft => ({
  id,
  path: "src/serve.ts",
  lines: { start: 4, end: 4, side: "new" },
  code: "serve()",
  note: `${id} note`,
  findingId: null,
});

const BATCHES = {
  empty: { message: "", comments: [] },
  tried: { message: "", comments: [draft("d1")] },
  refilled: { message: "", comments: [draft("d2")] },
  triedMessage: { message: "keep going", comments: [] },
  otherMessage: { message: "start over", comments: [] },
} satisfies Readonly<Record<string, DraftBatch>>;

const REFUSALS = {
  none: null,
  ofDraft: { message: "The Host is offline", drafts: ["d1"], note: "" },
  ofMessage: { message: "The Host is offline", drafts: [], note: "keep going" },
} satisfies Readonly<Record<string, BatchRefusal | null>>;

const inputOf = (c: {
  batch: keyof typeof BATCHES;
  send: "idle" | "pending" | "done" | "failed";
  refusal: keyof typeof REFUSALS;
  drafting: boolean;
}) => ({
  batch: BATCHES[c.batch],
  send: c.send,
  refusal: c.send === "failed" ? REFUSALS[c.refusal] : null,
  drafting: c.drafting,
});

const DOMAINS = {
  batch: ["empty", "tried", "refilled", "triedMessage", "otherMessage"] as const,
  send: ["idle", "pending", "done", "failed"] as const,
  refusal: ["none", "ofDraft", "ofMessage"] as const,
  drafting: [false, true],
};

test("a refusal shows exactly while a draft or the message it tried is still in the batch", () => {
  forEveryCombination(DOMAINS, (c) => {
    const view = feedbackCardOf(inputOf(c));
    const error = FeedbackCardView.$is("Card")(view) ? view.error : null;

    const stillHere =
      (c.refusal === "ofDraft" && c.batch === "tried") ||
      (c.refusal === "ofMessage" && c.batch === "triedMessage");

    expect(error !== null).toBe(c.send === "failed" && stillHere);
  });
});

test("the batch can be sent exactly when it holds something and no send is in flight", () => {
  forEveryCombination(DOMAINS, (c) => {
    const view = feedbackCardOf(inputOf(c));
    const canSend = FeedbackCardView.$is("Card")(view) && view.canSend;

    expect(canSend).toBe(c.batch !== "empty" && c.send !== "pending");
  });
});

test("the card hides exactly with nothing in the batch, no composer open and no send in flight", () => {
  forEveryCombination(DOMAINS, (c) => {
    expect(FeedbackCardView.$is("Hidden")(feedbackCardOf(inputOf(c)))).toBe(
      c.batch === "empty" && !c.drafting && c.send !== "pending"
    );
  });
});
