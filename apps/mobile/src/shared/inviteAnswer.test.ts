import { afterEach, describe, expect, test } from "bun:test";
import type { PendingInvite } from "@polaris/client/accounts";
import { walkMachine } from "@polaris/view-state/testing";
import {
  answerInvite,
  clearInviteAnswers,
  type InviteAnswerEvent,
  inviteAnswerable,
  inviteAnswerMachine,
  inviteAnswerOf,
  InviteView,
  inviteViewOf,
} from "./inviteAnswer.ts";
import { type InviteRow, nextInvites, openInviteRows } from "./invites.ts";

afterEach(clearInviteAnswers);

const EVENTS: ReadonlyArray<InviteAnswerEvent> = [
  { type: "open" },
  { type: "decline" },
  { type: "answered" },
  { type: "refused", failure: "The invite expired" },
];

const walk = walkMachine(inviteAnswerMachine, { events: EVENTS });

const tag = (key: string) => inviteViewOf(inviteAnswerOf(key))._tag;

describe("an Invite's answer (19-9)", () => {
  test("an answered Invite takes no second Open or Decline, and one on its way takes neither", () => {
    const moved = walk.edges.filter(
      (e) =>
        (e.event.type === "open" || e.event.type === "decline") &&
        !inviteAnswerable(inviteViewOf(e.state)) &&
        e.nextState.value !== e.state.value
    );

    expect(walk.states.map((s) => s.value)).toContain("accepted");
    expect(walk.states.map((s) => s.value)).toContain("declined");
    expect(moved).toEqual([]);
  });

  test("Open and Decline take a tap exactly in the states that may answer", () => {
    for (const state of walk.states) {
      const takes = EVENTS.slice(0, 2).some(
        (event) =>
          walk.edges.find((e) => e.state === state && e.event === event)?.nextState.value !==
          state.value
      );

      expect(inviteAnswerable(inviteViewOf(state))).toBe(takes);
    }
  });

  test("a failure is never shown under the next try", () => {
    for (const e of walk.edges)
      if (e.nextState.value === "opening" || e.nextState.value === "declining")
        expect(e.nextState.context.failure).toBeNull();
  });

  test("accepted before the Invites list refreshed: a second tap sends nothing (traced)", async () => {
    let accepts = 0;
    let declines = 0;

    const accept = async () => {
      accepts += 1;

      return { hostKey: "relay:h-1" };
    };

    await answerInvite("acc-1:inv-1", "open", accept);

    // The list still holds the Invite (its refresh hasn't landed), so the card could be tapped.
    const again = await answerInvite("acc-1:inv-1", "open", accept);

    const declined = await answerInvite("acc-1:inv-1", "decline", async () => {
      declines += 1;

      return { hostKey: "" };
    });

    expect([accepts, declines, again, declined]).toEqual([1, 0, null, null]);
    expect(tag("acc-1:inv-1")).toBe("Answered");
  });

  test("an Open that throws before it answers fails, not left Opening", async () => {
    const answer = await answerInvite("k", "open", () => {
      throw new Error("No account session");
    });

    expect([answer, tag("k")]).toEqual([{ failure: "No account session" }, "Failed"]);
  });

  test("Decline while Open is on its way sends nothing, and reads Opening", async () => {
    const reply = Promise.withResolvers<{ hostKey: string }>();
    const opening = answerInvite("k", "open", () => reply.promise);
    let declines = 0;

    const declined = await answerInvite("k", "decline", async () => {
      declines += 1;

      return { hostKey: "" };
    });

    expect([declined, declines, tag("k")]).toEqual([null, 0, "Opening"]);
    reply.resolve({ hostKey: "relay:h-1" });
    await opening;
    expect(tag("k")).toBe("Answered");
  });

  test("a refused Open says why, and the next try clears it while it is on its way", async () => {
    await answerInvite("k", "open", async () => ({ failure: "The invite expired" }));
    expect(inviteViewOf(inviteAnswerOf("k"))).toEqual(
      InviteView.Failed({ failure: "The invite expired" })
    );

    const reply = Promise.withResolvers<{ hostKey: string }>();
    const retry = answerInvite("k", "open", () => reply.promise);

    expect(tag("k")).toBe("Opening");
    reply.resolve({ hostKey: "relay:h-1" });
    await retry;
  });

  test("a task that throws fails the answer rather than leaving it opening", async () => {
    await answerInvite("k", "decline", () => Promise.reject(new Error("offline")));

    expect(tag("k")).toBe("Failed");
  });

  test("each Invite's answer is its own", async () => {
    await answerInvite("a", "decline", async () => ({ failure: "no" }));

    expect([tag("a"), tag("b")]).toEqual(["Failed", "Unanswered"]);
  });
});

const invite = (inviteId: string): PendingInvite => ({
  inviteId,
  owner: { personId: "p-ada", login: "ada", name: "Ada Example", avatarUrl: null },
  share: { id: "s-1", title: "Planning", kind: "session" },
  host: { name: "Studio" },
  role: "commenter",
  expiresAt: "2026-11-23T00:00:00.000Z",
});

describe("the Invites list (19-9)", () => {
  test("a server that didn't answer keeps its Account's Invites; one that did replaces them", () => {
    const before = new Map([
      ["acc-1", [invite("inv-1")]],
      ["acc-2", [invite("inv-2")]],
    ]);

    const after = nextInvites(before, [
      ["acc-1", null],
      ["acc-2", []],
      ["acc-3", null],
    ]);

    expect([...after]).toEqual([
      ["acc-1", [invite("inv-1")]],
      ["acc-2", []],
      ["acc-3", []],
    ]);
  });

  test("a row shows exactly when its Invite wasn't answered on this iPhone", async () => {
    await answerInvite("acc-1:inv-1", "open", async () => ({ hostKey: "h" }));
    await answerInvite("acc-1:inv-2", "open", async () => ({ failure: "no" }));

    const rows = ["acc-1:inv-1", "acc-1:inv-2", "acc-1:inv-3"].map(
      // SAFETY: openInviteRows reads only the key.
      (key) => ({ key }) as InviteRow
    );

    expect(openInviteRows(rows).map((row) => row.key)).toEqual(["acc-1:inv-2", "acc-1:inv-3"]);
  });
});
