/** V-389: a Data write takes one answer at a time, whichever path sends it. */
import "../../../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ApprovalDecision, Sequence } from "@polaris/protocol";
import { Predicate } from "effect";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { decide } from "../../needs-you/respond.ts";
import { fixtureWriteApproval } from "../preview/writeFixtures.ts";
import { answerWrite, forgetAnswer } from "../write/answer.ts";
import { mountWrite, seeWrites } from "../write/seen.testing.tsx";
import { cleanup } from "@testing-library/react";
import { clearDecisions } from "./decide.ts";

let bridge: FakeBridge;

let replies: Array<(ok: boolean) => void>;

let unsee: () => void;

beforeEach(() => {
  bridge = installFakeBridge();
  // The write's card is in front of the user, so its Allow may send from any path (V-392).
  unsee = seeWrites();
  replies = [];
  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        replies.push((ok) =>
          resolve(
            ok
              ? { ok: true, value: { sequence: Sequence.make(1) } }
              : { ok: false, error: { code: "CommandRejected", message: "no such request" } }
          )
        );
      })
  );
});

afterEach(() => {
  unsee();
  cleanup();
  standInBridge(null);
  clearDecisions();
});

const sent = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval") ? [command.decision._tag] : []
    );

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const DENY = Decisions.Deny({ reason: "do not run" });

const ALLOW = Decisions.Allow({ remember: false });

const fromCard = (request: ReturnType<typeof fixtureWriteApproval>, decision: ApprovalDecision) =>
  answerWrite(
    hostApprovalKey("local", request),
    { hostKey: "local", request },
    decision,
    Predicate.isTagged(decision, "Deny")
      ? { kind: "denied", reason: "do not run" }
      : { kind: "allowed" }
  );

const fromElsewhere = (
  request: ReturnType<typeof fixtureWriteApproval>,
  decision: ApprovalDecision
) => decide({ hostKey: "local", sessionId: request.sessionId, request }, decision);

test.each([
  ["the card's Deny, then an Inbox or notification Approve", fromCard, DENY, fromElsewhere, ALLOW],
  ["an Inbox Approve, then the card's Deny", fromElsewhere, ALLOW, fromCard, DENY],
  ["a hover card's Approve, then a shortcut's", fromElsewhere, ALLOW, fromElsewhere, ALLOW],
] as const)("%s: only the first is sent", async (_case, first, a, second, b) => {
  const request = fixtureWriteApproval(undefined, { id: `race-${a._tag}-${b._tag}` });

  mountWrite("local", request);
  const one = first(request, a);
  const two = second(request, b);

  await tick();
  expect(sent()).toEqual([a._tag]);
  replies.shift()?.(true);
  await Promise.all([one, two]);

  expect(sent()).toEqual([a._tag]);
  forgetAnswer(hostApprovalKey("local", request));
});

test("once the first answer is refused, the user's next one is sent", async () => {
  const request = fixtureWriteApproval(undefined, { id: "race-refused" });

  mountWrite("local", request);
  const one = fromElsewhere(request, ALLOW);

  await tick();
  replies.shift()?.(false);
  expect(await one).toBe(false);

  const two = fromCard(request, DENY);

  await tick();
  expect(sent()).toEqual(["Allow", "Deny"]);
  replies.shift()?.(true);
  await two;
  forgetAnswer(hostApprovalKey("local", request));
});
