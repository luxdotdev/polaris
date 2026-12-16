import { describe, expect, test } from "bun:test";
import { forEveryCombination, renderEach, walkMachine } from "@polaris/view-state/testing";
import { actionBarBanner } from "./copy.ts";
import {
  openReplies,
  type ReplyEvent,
  replyMachine,
  type ReplyState,
  ReplyView,
  replyOf,
  replyViewOf,
} from "./reply.ts";

const EVENTS: ReadonlyArray<ReplyEvent> = [
  { type: "open" },
  { type: "edit", text: "" },
  { type: "edit", text: "rename it" },
  { type: "cancel" },
  { type: "send" },
  { type: "sent" },
  { type: "failed", message: "The host isn't connected" },
];

const walk = walkMachine(replyMachine, { events: EVENTS });

const ACCEPT_KINDS = [
  "ready",
  "paused",
  "checking",
  "unchecked",
  "working",
  "accepted",
  "sending",
] as const;

const STATES: ReadonlyArray<ReplyState> = ["closed", "typing", "sending", "failed"];

const locked = (accept: string) => accept === "accepted" || accept === "sending";

describe("Send back's reply (18-6)", () => {
  test("a send that fails keeps the reply it sent, to send again", () => {
    const failing = walk.edges.filter(
      (e) => e.event.type === "failed" && e.state.value === "sending"
    );

    expect(failing.length).toBeGreaterThan(0);

    for (const edge of failing) {
      expect(edge.nextState.value).toBe("failed");
      expect(edge.nextState.context.text).toBe(edge.state.context.text);
    }
  });

  test("while a reply is in flight it can't be changed, cancelled or sent again", () => {
    const moved = walk.edges.filter(
      (e) =>
        e.state.value === "sending" &&
        e.event.type !== "sent" &&
        e.event.type !== "failed" &&
        JSON.stringify(e.nextState) !== JSON.stringify(e.state)
    );

    expect(moved.map((e) => e.event.type)).toEqual([]);
  });

  test("only a reply with words in it goes", () => {
    const sends = walk.edges.filter(
      (e) => e.nextState.value === "sending" && e.state.value !== "sending"
    );

    expect(sends.length).toBeGreaterThan(0);
    expect(sends.filter((e) => e.state.context.text.trim() === "")).toEqual([]);
  });

  test("every reachable reply renders, and a failed one shows its reply and why", () => {
    for (const { snapshot, rendered } of renderEach(walk, (s) => replyViewOf(s, "ready"))) {
      if (snapshot.value === "failed")
        expect(rendered).toEqual(
          ReplyView.Failed({ text: snapshot.context.text, message: snapshot.context.error ?? "" })
        );

      if (snapshot.value === "sending") expect(ReplyView.$is("Sending")(rendered)).toBe(true);
    }
  });

  test("the field is open exactly when typing or failed and Accept isn't going or done", () => {
    forEveryCombination(
      {
        state: STATES,
        text: ["", " ", "rename it"],
        error: [null, "lost the connection"],
        accept: ACCEPT_KINDS,
      },
      ({ state, text, error, accept }) => {
        const view = replyOf({ state, context: { text, error }, accept });
        const open = ReplyView.$is("Typing")(view) || ReplyView.$is("Failed")(view);

        expect(open).toBe((state === "typing" || state === "failed") && !locked(accept));
        expect(ReplyView.$is("Sending")(view)).toBe(state === "sending");
        expect(ReplyView.$is("Closed")(view) && view.canOpen).toBe(
          state === "closed" && !locked(accept)
        );

        if (ReplyView.$is("Typing")(view)) expect(view.canSend).toBe(text.trim() !== "");
      }
    );
  });

  test("the banner says a reply failed, or that it's on its way, before Accept's status", () => {
    forEveryCombination(
      {
        reply: [
          ReplyView.Closed({ canOpen: true }),
          ReplyView.Sending({ text: "x" }),
          ReplyView.Failed({ text: "x", message: "reply failed" }),
        ],
        notice: [null, "accept failed"],
        accept: [{ kind: "working" as const }, { kind: "ready" as const }],
      },
      ({ reply, notice, accept }) => {
        const banner = actionBarBanner(notice, accept, reply);

        expect(banner?.text === "reply failed").toBe(ReplyView.$is("Failed")(reply));
        expect(banner?.text === "Sending back…").toBe(
          ReplyView.$is("Sending")(reply) && notice === null
        );
        expect(banner?.text === "accept failed").toBe(
          notice !== null && !ReplyView.$is("Failed")(reply)
        );
      }
    );
  });
});

describe("the reply store (18-6)", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test("a failed send reopens with the typed reply and the Host's reason", async () => {
    const replies = openReplies();
    const sent: string[] = [];

    const submit = (text: string) => {
      sent.push(text);

      return Promise.resolve("The host isn't connected");
    };

    replies.act("k", { type: "open" }, submit);
    replies.act("k", { type: "edit", text: "rename it" }, submit);
    replies.act("k", { type: "send" }, submit);
    await settle();

    expect(sent).toEqual(["rename it"]);
    expect(replyViewOf(replies.get("k"), "ready")).toEqual(
      ReplyView.Failed({ text: "rename it", message: "The host isn't connected" })
    );
  });

  test("a second Send while the first is in flight sends nothing", async () => {
    const replies = openReplies();
    const answer = Promise.withResolvers<string | null>();
    let calls = 0;

    const submit = () => {
      calls += 1;

      return answer.promise;
    };

    replies.act("k", { type: "open" }, submit);
    replies.act("k", { type: "edit", text: "rename it" }, submit);
    replies.act("k", { type: "send" }, submit);
    replies.act("k", { type: "send" }, submit);
    replies.act("k", { type: "open" }, submit);
    expect(calls).toBe(1);

    answer.resolve(null);
    await settle();
    expect(replyViewOf(replies.get("k"), "ready")).toEqual(ReplyView.Closed({ canOpen: true }));
  });
});
