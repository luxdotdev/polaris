import { AttemptState } from "@polaris/protocol";
import { forEveryCombination, renderEach, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { isUnhandled, transition } from "xstate";
import type { RefusalCopy } from "../model/index.ts";
import {
  CLAIM_REVIEW_STATES,
  ClaimCardView,
  claimCardViewOf,
  type ClaimReviewEvent,
  claimReviewMachine,
  type ClaimReviewSnapshot,
  rowApproveStateOf,
} from "./claimReview.ts";

const REFUSAL: RefusalCopy = { message: "Merge failed", offerApprove: true };

/** Bounded tokens (1, 2) and heads (h1, h2) so stale replies and amendments are tried in every state. */
const EVENTS: ReadonlyArray<ClaimReviewEvent> = [
  { type: "submit", token: 1, kind: "approve", head: "h1" },
  { type: "submit", token: 2, kind: "approve", head: "h2" },
  { type: "submit", token: 1, kind: "accept", head: "h1" },
  { type: "submit", token: 2, kind: "send-back", head: "h1" },
  { type: "succeed", token: 1, kind: "approve", head: "h1" },
  { type: "succeed", token: 2, kind: "approve", head: "h2" },
  { type: "succeed", token: 1, kind: "accept", head: "h1" },
  { type: "succeed", token: 2, kind: "send-back", head: "h1" },
  { type: "fail", token: 1, refusal: { head: "h1", copy: REFUSAL } },
  { type: "fail", token: 2, refusal: null },
  { type: "cancel" },
  { type: "clearRefusal" },
];

const walk = walkMachine(claimReviewMachine, { events: EVENTS, limit: 2000 });

const handled = (state: ClaimReviewSnapshot, event: ClaimReviewEvent) =>
  !isUnhandled(state, transition(claimReviewMachine, state, event));

describe("claimReviewMachine graph walk (02-4)", () => {
  test("reaches every state: idle, dismissed, submitting, approved, refused and settled", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(CLAIM_REVIEW_STATES));
  });

  test("submitting and settled ignore every submit and cancel", () => {
    for (const state of walk.states.filter(
      (s) => s.value === "submitting" || s.value === "settled"
    )) {
      expect(handled(state, { type: "submit", token: 9, kind: "approve", head: "h9" })).toBe(false);
      expect(handled(state, { type: "submit", token: 9, kind: "accept", head: "h9" })).toBe(false);
      expect(handled(state, { type: "cancel" })).toBe(false);
    }
  });

  test("an Approve on the already-approved head is ignored, while Accept, Send back and amended heads run", () => {
    for (const state of walk.states) {
      if (state.value === "submitting" || state.value === "settled") continue;
      const head = state.context.approvedHead;

      if (head !== null) {
        expect(handled(state, { type: "submit", token: 9, kind: "approve", head })).toBe(false);
        expect(handled(state, { type: "submit", token: 9, kind: "approve", head: "other" })).toBe(
          true
        );
        expect(handled(state, { type: "submit", token: 9, kind: "accept", head })).toBe(true);
        expect(handled(state, { type: "submit", token: 9, kind: "send-back", head })).toBe(true);
      }
    }
  });

  test("succeed and fail count only while submitting and only for the active token", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "succeed" && event.type !== "fail") continue;
      const matches = state.value === "submitting" && state.context.token === event.token;

      if (!matches) {
        expect([handled(state, event), nextState.value]).toEqual([false, state.value]);
        continue;
      }

      const expected =
        event.type === "fail" ? "refused" : event.kind === "approve" ? "approved" : "settled";

      expect([handled(state, event), nextState.value]).toEqual([true, expected]);
    }
  });

  test("pendingKind is set only in submitting, and refusal is cleared outside refused", () => {
    for (const state of walk.states) {
      expect(state.context.pendingKind !== null).toBe(state.value === "submitting");

      if (state.value !== "refused") expect(state.context.refusal).toBeNull();
    }
  });

  test("each reachable state renders a valid ClaimCardView with no stale refusal or reopened dismissed form", () => {
    const rendered = renderEach(walk, (snapshot) =>
      forEveryCombination(
        {
          attemptState: AttemptState.literals,
          claimHead: ["h1", "h2"] as const,
          approvedByUser: [false, true],
          handed: [false, true],
          paused: [false, true],
          requestedMode: [null, "approve", "accept", "send-back"] as const,
        },
        (input) => {
          const view = claimCardViewOf(snapshot, input);
          const approved = view.approved;

          // The user's approval always shows; one the Daemon took shows only for its own head.
          if (input.approvedByUser) expect(approved).toBe(true);

          if (!input.approvedByUser)
            expect(approved).toBe(snapshot.context.approvedHead === input.claimHead);

          ClaimCardView.$match(view, {
            Reading: () => {
              // Reading is valid when not in review, settled, dismissed/approved with no explicit request, or neither handed nor paused.
              if (
                input.attemptState === "review" &&
                snapshot.value !== "settled" &&
                snapshot.value !== "submitting" &&
                input.requestedMode !== null
              )
                throw new Error("explicit requestedMode must open the review form");
            },
            ReviewForm: ({ mode, submitting, refusal }) => {
              expect(input.attemptState).toBe("review");

              // An explicit request opens exactly the form asked for.
              if (input.requestedMode !== null) expect(mode).toBe(input.requestedMode);
              expect(snapshot.value).not.toBe("settled");
              expect(submitting).toBe(snapshot.value === "submitting");

              // Dismissed never auto-opens when paused or handed if no explicit mode was requested.
              if (snapshot.value === "dismissed") expect(input.requestedMode).not.toBeNull();

              // An approved Claim never auto-opens Send back when paused.
              if (approved && input.requestedMode === null && !submitting)
                throw new Error(`approved Claim auto-opened ${mode}`);

              // A refusal only shows for the matching Claim head and never while submitting.
              if (refusal !== null) {
                expect(submitting).toBe(false);
                expect(snapshot.context.refusal?.head).toBe(input.claimHead);
              }
            },
          });

          // Row-level Approve is always disabled while submitting, settled, or already approved for this head.
          const row = rowApproveStateOf(snapshot, {
            approvedByUserAt: input.approvedByUser ? "2026-10-01T12:00:00Z" : null,
            claim: { head: input.claimHead },
          });

          // The row's Approve and the card never disagree on whether this head is approved.
          expect(row.approved).toBe(approved);

          if (snapshot.value === "submitting" || snapshot.value === "settled" || approved)
            expect(row.disabled).toBe(true);
        }
      )
    );

    expect(rendered.length).toBe(walk.states.length);
  });
});
