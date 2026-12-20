import { afterEach, expect, test } from "bun:test";
import { ApprovalDecision } from "@polaris/protocol";
import { Effect } from "effect";
import { events as eventsFor } from "./testing/events.ts";
import { FAKE_SESSION_ID, ofTag, stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

afterEach(stopFakes);

const ev = eventsFor(FAKE_SESSION_ID);

const base = `/api/session/${FAKE_SESSION_ID}`;

const action = "polaris_browser_5e551011aaaa_call";

const deps = {
  browser: { forSession: () => Effect.succeed({ command: "browser", args: [], env: {} }) },
};

const remember = ApprovalDecision.cases.Allow.make({ remember: true });

const input = { calls: [{ tool: "polaris_browser.click", arguments: { ref: "e7" } }] };

const ask = (id: string) => {
  const event = ev.permission(id, action, ["*"]);

  return { ...event, data: { ...event.data, source: { type: "tool", id, messageID: "msg_a" } } };
};

for (const recovered of [true, false]) {
  test(`resume ${recovered ? "recovers the matching running Browser call" : "refuses an unresolved Browser call even on Allow"}`, async () => {
    const { fake, result } = await withSession(
      ({ session, waitFor }) =>
        Effect.gen(function* () {
          const approval = yield* waitFor("ApprovalRequested");
          yield* session.respond(approval.requestId, remember);

          return approval;
        }),
      {
        deps,
        resumeCursor: FAKE_SESSION_ID,
        setup(server) {
          server.respond(`GET ${base}/permission`, () => ({ data: [ask("pending").data] }));
          server.respond(`GET ${base}/message/msg_a`, () => ({
            data: {
              type: "assistant",
              id: "msg_a",
              content: [
                {
                  type: "tool",
                  name: action,
                  id: "other",
                  state: {
                    status: "running",
                    input: { calls: [{ tool: "polaris_browser.open" }] },
                  },
                },
                {
                  type: "tool",
                  name: action,
                  id: "pending",
                  state: { status: recovered ? "running" : "completed", input },
                },
              ],
            },
          }));
        },
      }
    );

    const reply = fake.sent(`POST ${base}/permission/pending/reply`)[0]?.body;

    if (recovered) {
      expect(result).toMatchObject({ title: "polaris_browser.click", detail: '{"ref":"e7"}' });
      expect(reply).toEqual({ decision: "once" });
    } else {
      expect(reply).toMatchObject({
        decision: "reject",
        message: "The browser tool or its input could not be recovered. Issue the call again.",
      });
      expect(result.title).toContain("Unresolved");
    }
  });
}

for (const pending of [true, false]) {
  test(`a failed remembered Browser reply keeps streaming and ${pending ? "asks again" : "skips the resolved request"}`, async () => {
    const { events } = await withSession(
      ({ session, emit, waitFor, until, events }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("t", "browse"));
          emit(ev.started(), ...ev.toolCalled("first", action, input), ask("first"));
          const first = yield* waitFor("ApprovalRequested");
          yield* session.respond(first.requestId, remember);
          emit(
            ...ev.toolCalled("next", action, input),
            ask("next"),
            ev.text("after", "still connected")
          );
          yield* until(
            () => ofTag(events, "Exited").length > 0 || ofTag(events, "ItemCompleted").length > 0,
            "event after failed reply"
          );
        }),
      {
        deps,
        setup(server) {
          server.respond(
            `POST ${base}/permission/next/reply`,
            () => new Response("{}", { status: 409 })
          );
          server.respond(`GET ${base}/permission`, () => ({
            data: pending ? [ask("next").data] : [],
          }));
        },
      }
    );

    expect(ofTag(events, "ItemCompleted")[0]?.item).toMatchObject({ text: "still connected" });
    expect(ofTag(events, "ApprovalRequested").map((e) => e.title)).toEqual(
      pending ? ["polaris_browser.click", "polaris_browser.click"] : ["polaris_browser.click"]
    );
  });
}
