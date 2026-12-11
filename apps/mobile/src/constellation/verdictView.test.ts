import { expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { keptStore } from "../duo/kept.ts";
import { createVerdictOutbox, type Delivery, deliveryKey, type VerdictSteps } from "./outbox.ts";
import { chosen, type ClaimRef, claimKey, type Unsent } from "./unsent.ts";
import { newCommandId, type Verdict } from "./verdict.ts";
import { VerdictView, verdictHandlers, verdictViewOf } from "./verdictView.ts";

const claim: ClaimRef = { attemptId: "B3-a2", revision: 7, head: "4c19e2a" };

const replaced: ClaimRef = { ...claim, head: "9f00d1b" };

type DeliveryCase = "none" | "sending" | "lost" | "refused" | "delivered" | "failed-unexplained";

const deliveryOf = (state: DeliveryCase, verdict: Verdict): Delivery | null => {
  if (state === "none") return null;
  const input = { verdict, constellationId: "c1", taskId: "B3", ...claim, reply: "sent answer" };

  const failure =
    state === "lost" || state === "refused"
      ? { step: "message" as const, message: "no route", refused: state === "refused" }
      : null;

  return {
    key: deliveryKey(input),
    input,
    approveId: newCommandId(),
    messageId: newCommandId(),
    approved: false,
    state: state === "sending" || state === "delivered" ? state : "failed",
    failure,
  };
};

type UnsentCase = "none" | "choose" | "reply" | "typed" | "other claim";

const unsentOf = (u: UnsentCase, verdict: Verdict): Unsent | null => {
  const key = claimKey(claim);

  if (u === "none") return null;

  if (u === "choose") return { claim: key, step: { kind: "choose" }, draft: null };

  if (u === "other claim") return { ...chosen(claimKey(replaced), verdict), draft: "old" };

  return { ...chosen(key, verdict), draft: u === "typed" ? "typed reason" : null };
};

test("one view decides a handed claim's verdict for every surface", () => {
  forEveryCombination(
    {
      handed: [true, false],
      delivery: ["none", "sending", "lost", "refused", "delivered", "failed-unexplained"],
      unsent: ["none", "choose", "reply", "typed", "other claim"],
      verdict: ["accept", "send-back"],
      acceptSends: [true, false],
    },
    ({ handed, delivery, unsent, verdict, acceptSends }) => {
      const d = deliveryOf(delivery, verdict);

      const input = {
        claim: handed ? claim : null,
        delivery: d,
        unsent: unsentOf(unsent, verdict),
      };

      const view = verdictViewOf({ ...input, acceptSends });
      const elsewhere = verdictViewOf({ ...input, acceptSends: !acceptSends });
      const replying = unsent === "reply" || unsent === "typed";

      expect(VerdictView.$is("Reviewing")(view)).toBe(!handed && d === null);
      expect(VerdictView.$is("Delivered")(view)).toBe(delivery === "delivered");
      expect(VerdictView.$is("Choose")(view)).toBe(handed && d === null && !replying);

      // The surfaces differ only in what Choose's Accept does; every other step is the same.
      if (VerdictView.$is("Choose")(view)) expect(view.acceptSends).toBe(acceptSends);
      else expect(elsewhere).toEqual(view);

      if (!VerdictView.$is("Reply")(view)) return;
      expect(view.verdict).toBe(verdict);
      // A typed answer shows exactly while nothing reached the Host and it was typed on this claim.
      expect(view.text === "typed reason").toBe(
        unsent === "typed" && (d === null || delivery === "refused")
      );
      expect(view.label === "Retry").toBe(delivery === "lost" || delivery === "failed-unexplained");
      expect(view.editable).toBe(d === null || delivery === "refused");
      expect(view.sending).toBe(delivery === "sending");
    }
  );
});

test("a reason typed on the All tasks rail is the one the claim sheet shows (17-9 traced bug)", () => {
  const choices = keptStore<Unsent>();
  const key = "host/c1/B3";
  const onUnsent = (next: Unsent) => choices.set(key, next);

  const rail = () =>
    verdictViewOf({
      claim,
      delivery: null,
      unsent: choices.all().get(key) ?? null,
      acceptSends: false,
    });

  const on = () =>
    verdictHandlers({
      view: rail(),
      unsent: choices.all().get(key) ?? null,
      onUnsent,
      onVerdict: () => undefined,
      onCancel: () => undefined,
    });

  on().choose("send-back");
  on().draft("Sort offline hosts last");

  // The claim sheet mounts later, from the same kept choice.
  const sheet = verdictViewOf({
    claim,
    delivery: null,
    unsent: choices.all().get(key) ?? null,
    acceptSends: true,
  });

  expect(VerdictView.$is("Reply")(sheet)).toBe(true);
  expect(sheet).toMatchObject({ verdict: "send-back", text: "Sort offline hosts last" });
});

test.each([
  ["the claim sheet sends Accept at once", true],
  ["the rail and the Duo pane open the answer first", false],
] as const)("%s", (_, acceptSends) => {
  const sent: string[] = [];
  let unsent: Unsent | null = null;
  const view = () => verdictViewOf({ claim, delivery: null, unsent, acceptSends });

  verdictHandlers({
    view: view(),
    unsent,
    onUnsent: (next) => (unsent = next),
    onVerdict: (v, reply) => void sent.push(`${v}:${reply}`),
    onCancel: () => undefined,
  }).choose("accept");

  expect(sent).toEqual(acceptSends ? ["accept:"] : []);
  expect(VerdictView.$is(acceptSends ? "Choose" : "Reply")(view())).toBe(true);
});

test("Cancel forgets the choice, and a claim with nothing to decide never offers Choose", () => {
  let unsent: Unsent | null = chosen(claimKey(claim), "send-back");
  let cancelled = 0;

  const on = verdictHandlers({
    view: verdictViewOf({ claim, delivery: null, unsent, acceptSends: false }),
    unsent,
    onUnsent: (next) => (unsent = next),
    onVerdict: () => undefined,
    onCancel: () => (cancelled += 1),
  });

  on.cancel();
  expect(cancelled).toBe(1);
  expect(
    VerdictView.$is("Choose")(verdictViewOf({ claim, delivery: null, unsent, acceptSends: false }))
  ).toBe(true);
  expect(
    VerdictView.$is("Reviewing")(
      verdictViewOf({ claim: null, delivery: null, unsent, acceptSends: false })
    )
  ).toBe(true);
});

const steps: VerdictSteps = { approve: async () => undefined, tell: async () => undefined };

test("the claim sheet keeps the delivered line after the claim leaves the user", async () => {
  const outbox = createVerdictOutbox();

  const input = {
    verdict: "accept" as const,
    constellationId: "c1",
    taskId: "B3",
    ...claim,
    reply: "",
  };

  await outbox.submit(steps, input);

  // Accepted: the claim is no longer handed to the user.
  const sheet = verdictViewOf({
    claim: null,
    delivery: outbox.find("c1", "B3", null, claim.attemptId),
    unsent: null,
    acceptSends: true,
  });

  const rail = verdictViewOf({
    claim: null,
    delivery: outbox.find("c1", "B3", null),
    unsent: null,
    acceptSends: false,
  });

  expect(sheet).toEqual(VerdictView.Delivered({ line: "Approved, and the lead has your answer." }));
  expect(VerdictView.$is("Reviewing")(rail)).toBe(true);
  expect(outbox.find("c1", "B3", null, "B3-a1")).toBeNull();
});
