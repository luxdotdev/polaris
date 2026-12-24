import { expect, test } from "bun:test";
import { ApprovalDecision, ApprovalRequest, HostStreamItem } from "@polaris/protocol";
import { decodeHostSlice } from "@polaris/protocol/relay";
import { answerTo, askedOf, PushAction, type PushResponse } from "../push/answer.ts";
import { Option, Result, Schema } from "effect";
import { applyHostItem, emptyHostFeed } from "../home/feed/fold.ts";
import {
  commandApproval,
  DomainEvent,
  event,
  minutesAgo,
  originApproval,
  question,
  secretRequest,
  session,
  snapshot,
  summary,
} from "../home/fixtures.testing.ts";
import { confirmedBy, decodeLiveAnswer, liveAnswerOf } from "./answer.ts";
import { liveContent } from "./content.ts";

const push = commandApproval("s1", "r1", "git push");

const notified = (response: Omit<PushResponse, "body">) => {
  const asked = askedOf({ ...response, body: push.title });

  return asked && Result.getOrThrow(answerTo(asked, push));
};

const target = { hostId: "studio", sessionId: "s1", requestId: "r1", line: "git push" };

test.each([
  ["approve", PushAction.approve],
  ["always", PushAction.always],
  ["deny", PushAction.deny],
] as const)(
  "the takeover's %s is the notification's answer, sent once from either",
  (decision, action) => {
    const notification = notified({
      actionIdentifier: action,
      category: "approval",
      userInfo: [{ polaris: { kind: "needs-you", ...target } }],
    });

    const answer = Option.getOrThrow(decodeLiveAnswer({ ...target, decision }));

    expect(notification?.dispatch).toEqual(liveAnswerOf(answer, push).dispatch);
  }
);

test("notifications and the takeover deduplicate independently for two owners of the same request id", () => {
  const commands = ["s1", "child"].map((sessionId) => {
    const notification = notified({
      actionIdentifier: PushAction.approve,
      category: "approval",
      userInfo: [{ polaris: { kind: "needs-you", ...target, sessionId } }],
    });

    const takeover = liveAnswerOf(
      Option.getOrThrow(decodeLiveAnswer({ ...target, sessionId, decision: "approve" })),
      push
    );

    expect(notification?.dispatch).toEqual(takeover.dispatch);
    expect(takeover.dispatch.command).toMatchObject({ sessionId, requestId: target.requestId });

    return takeover.dispatch.commandId;
  });

  expect(new Set(commands).size).toBe(2);
});

test("anything the intent didn't send is no answer", () => {
  expect(Option.isNone(decodeLiveAnswer({ ...target, decision: "maybe" }))).toBe(true);
  expect(Option.isNone(decodeLiveAnswer({ hostId: "studio" }))).toBe(true);
});

const feed = applyHostItem(
  emptyHostFeed,
  snapshot({
    sessions: [
      summary(session({ id: "s1", state: "needs-you" }), [
        commandApproval("s1", "r1", "git push origin main"),
      ]),
    ],
  })
);

test.each([
  ["a cut line", { line: "git push or…" }, false],
  ["nothing but the cut mark", { line: "…" }, false],
  ["the whole line", { line: "git push origin main" }, true],
  ["other words for the request", { line: "ls" }, false],
  ["a request open on another session", { sessionId: "s2", line: "git push origin main" }, false],
  [
    "a request the Host doesn't have open",
    { requestId: "r9", line: "git push origin main" },
    false,
  ],
] as const)("the Host's own feed confirms %s: %p", (_, change, confirmed) => {
  const answer = Option.getOrThrow(decodeLiveAnswer({ ...target, decision: "approve", ...change }));

  expect(confirmedBy(feed, answer) !== null).toBe(confirmed);
});

test("the takeover confirms an inherited request by its owner and exact line, and answers the child", () => {
  const parent = session({ id: "s1", state: "needs-you" });
  const parentRequest = commandApproval(parent.id, "r1", "git push origin main", minutesAgo(1));
  const inherited = commandApproval("child", "r1", "git push origin staging", minutesAgo(2));

  const opened = HostStreamItem.cases.Event.make({
    envelope: event(2, DomainEvent.cases.ApprovalRequested.make({ request: inherited })).envelope,
    approvalSessionId: parent.id,
  });

  const feed = [snapshot({ sessions: [summary(parent, [parentRequest])] }), opened].reduce(
    applyHostItem,
    emptyHostFeed
  );

  const host = { hostId: target.hostId, hostAddress: "address", name: "Studio", feed };
  const [encoded] = liveContent([host]).slices;
  const need = Option.getOrThrow(decodeHostSlice(encoded ?? "")).need;

  const answer = Option.getOrThrow(
    decodeLiveAnswer({ ...need, hostId: host.hostId, decision: "deny" })
  );

  expect(confirmedBy(feed, answer)).toEqual(inherited);
  expect(confirmedBy(feed, { ...answer, line: parentRequest.title })).toBeNull();
  expect(confirmedBy(feed, { ...answer, sessionId: parent.id })).toBeNull();
  expect(liveAnswerOf(answer, inherited).dispatch.command).toMatchObject({
    sessionId: inherited.sessionId,
    requestId: inherited.id,
  });
});

test("a takeover's answer never decides a secret, even when its line matches", () => {
  const withSecret = applyHostItem(
    emptyHostFeed,
    snapshot({
      sessions: [
        summary(session({ id: "s1", state: "needs-you" }), [
          secretRequest("s1", "r1", "git push origin main", "To push"),
        ]),
      ],
    })
  );

  for (const decision of ["approve", "always", "deny"] as const) {
    const answer = Option.getOrThrow(
      decodeLiveAnswer({ ...target, line: "git push origin main", decision })
    );

    expect(confirmedBy(withSecret, answer)).toBeNull();
  }
});

test("the takeover sends no Always for what is asked each time, from an older Daemon's slice (ENG-1793)", () => {
  const input = commandApproval("s1", "r1", "Use the keyboard", minutesAgo(1), "headed-input");

  const feed = applyHostItem(
    emptyHostFeed,
    snapshot({ sessions: [summary(session({ id: "s1", state: "needs-you" }), [input])] })
  );

  const confirmed = (decision: "approve" | "always" | "deny") =>
    confirmedBy(
      feed,
      Option.getOrThrow(decodeLiveAnswer({ ...target, line: input.title, decision }))
    ) !== null;

  expect([confirmed("approve"), confirmed("always"), confirmed("deny")]).toEqual([
    true,
    false,
    true,
  ]);
});

test.each([
  ["POST", "reads-and-writes"],
  ["GET", "reads"],
] as const)(
  "the takeover's Approve of a %s names %s, from the Host's own request (ENG-1628)",
  (method, originScope) => {
    const waiting = originApproval("s1", "r1", method);

    const feed = applyHostItem(
      emptyHostFeed,
      snapshot({ sessions: [summary(session({ id: "s1", state: "needs-you" }), [waiting])] })
    );

    const answer = Option.getOrThrow(
      decodeLiveAnswer({ ...target, line: waiting.title, decision: "approve" })
    );

    const request = confirmedBy(feed, answer);

    if (request === null) throw new Error("the Host has it open");
    expect(liveAnswerOf(answer, request).dispatch.command).toMatchObject({
      decision: ApprovalDecision.cases.Allow.make({ remember: false, originScope }),
    });
  }
);

test("the takeover leaves an attach to the app, even when its line matches", () => {
  const attach = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(commandApproval("s1", "r1", "git push", minutesAgo(1))),
    profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 },
  });

  const feed = applyHostItem(
    emptyHostFeed,
    snapshot({ sessions: [summary(session({ id: "s1", state: "needs-you" }), [attach])] })
  );

  for (const decision of ["approve", "deny"] as const)
    expect(
      confirmedBy(feed, Option.getOrThrow(decodeLiveAnswer({ ...target, decision })))
    ).toBeNull();
});

test("the takeover never decides a question, even when its line matches (V-531)", () => {
  const asked = question("s1", "r1", "git push", ["main"], minutesAgo(1));

  const feed = applyHostItem(
    emptyHostFeed,
    snapshot({ sessions: [summary(session({ id: "s1", state: "needs-you" }), [asked])] })
  );

  expect(asked).toMatchObject({ kind: "question", title: target.line });

  for (const decision of ["approve", "deny"] as const)
    expect(
      confirmedBy(feed, Option.getOrThrow(decodeLiveAnswer({ ...target, decision })))
    ).toBeNull();
});

test.each(["approve", "always"] as const)(
  "a takeover may %s the command but not its description (V-542)",
  (decision) => {
    const request = Schema.decodeUnknownSync(ApprovalRequest)({
      ...Schema.encodeSync(ApprovalRequest)(push),
      title: "Run the tests",
      detail: "bun test",
      commandText: "bun test",
    });

    const feed = applyHostItem(
      emptyHostFeed,
      snapshot({
        sessions: [summary(session({ id: "s1", state: "needs-you" }), [request])],
      })
    );

    const answer = (line: string) =>
      Option.getOrThrow(decodeLiveAnswer({ ...target, line, decision }));

    expect(confirmedBy(feed, answer("Run the tests"))).toBeNull();
    expect(confirmedBy(feed, answer("bun test"))).toEqual(request);
  }
);

test.each<[string, Partial<ApprovalRequest>]>([
  ["without the exact command (V-542)", { commandText: undefined }],
  ["with part of it hidden (V-547)", { textExact: false }],
  ["from an older Daemon", { textExact: undefined }],
  ["to change files (V-554)", { kind: "file-change" }],
])("the takeover cannot approve a request %s", (_, fields) => {
  const request = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(push),
    ...fields,
  });

  const feed = applyHostItem(
    emptyHostFeed,
    snapshot({
      sessions: [summary(session({ id: "s1", state: "needs-you" }), [request])],
    })
  );

  const answer = Option.getOrThrow(decodeLiveAnswer({ ...target, decision: "approve" }));

  expect(confirmedBy(feed, answer)).toBeNull();
});
