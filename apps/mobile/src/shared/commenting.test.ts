import { afterEach, describe, expect, test } from "bun:test";
import { CommentAnchor, TurnId } from "@polaris/protocol";
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Option } from "effect";
import {
  clearCommenting,
  type CommentTarget,
  commentKeyOf,
  commentPostOf,
  commentSendOf,
  ComposerView,
  composerInputOf,
  composerViewOf,
  editedComment,
  postComment,
  SendBarView,
  sendBarOf,
  sendBatch,
  targetAfter,
} from "./commenting.ts";

afterEach(clearCommenting);

const SCOPE = "h-1/s-1";

const on = (messageId: string, quote = "Ship it"): CommentTarget => ({
  anchor: CommentAnchor.cases.MessageText.make({
    turnId: TurnId.make("t-1"),
    messageId,
    start: 0,
    end: quote.length,
    quote,
  }),
  quote,
});

/** The thread's target, as `useSharedThread` holds it. */
const thread = (first: CommentTarget | null) => {
  let target = first;

  return {
    target: () => target,
    set: (next: CommentTarget | null) => {
      target = next;
    },
    clear: (sent: string) => {
      target = targetAfter(SCOPE, target, sent);
    },
  };
};

const tagOf = (target: CommentTarget | null, body: string) =>
  composerViewOf(
    composerInputOf(
      target !== null,
      body,
      commentPostOf(target === null ? "" : commentKeyOf(SCOPE, target))
    )
  )._tag;

describe("the Comment composer (19-10)", () => {
  test("a Comment taken after another was started leaves the new one open (traced)", async () => {
    const a = on("m-1");
    const b = on("m-2", "Rename it");
    const t = thread(a);
    const reply = Promise.withResolvers<string | null>();
    const posting = postComment(commentKeyOf(SCOPE, a), () => reply.promise, t.clear);

    t.set(b);
    reply.resolve(null);
    await posting;

    expect(t.target()).toBe(b);
  });

  test("the composer closes when its own Comment is taken", async () => {
    const a = on("m-1");
    const t = thread(a);

    await postComment(commentKeyOf(SCOPE, a), async () => null, t.clear);

    expect(t.target()).toBeNull();
  });

  test("two messages quoting the same words keep their own post", async () => {
    const a = on("m-1", "Ship it");
    const b = on("m-2", "Ship it");

    await postComment(
      commentKeyOf(SCOPE, a),
      async () => "Comments are off",
      () => undefined
    );

    expect([tagOf(a, "x"), tagOf(b, "x")]).toEqual(["Refused", "Writing"]);
  });

  test("a refusal goes while the retry is on its way and once the text is edited", async () => {
    const a = on("m-1");
    const key = commentKeyOf(SCOPE, a);

    await postComment(
      key,
      async () => "Comments are off",
      () => undefined
    );

    const reply = Promise.withResolvers<string | null>();

    const retry = postComment(
      key,
      () => reply.promise,
      () => undefined
    );

    expect(tagOf(a, "x")).toBe("Commenting");
    reply.resolve("Still off");
    await retry;
    expect(tagOf(a, "x")).toBe("Refused");
    editedComment(key);
    expect(tagOf(a, "xy")).toBe("Writing");
  });

  test("Comment pressed twice in one round posts once", async () => {
    const a = on("m-1");
    let posted = 0;

    const post = () =>
      postComment(
        commentKeyOf(SCOPE, a),
        async () => {
          posted += 1;

          return null;
        },
        () => undefined
      );

    await Promise.all([post(), post()]);

    expect(posted).toBe(1);
  });

  test("the composer's view is decided by the target, the text and the post together", () => {
    forEveryCombination(
      {
        targeted: [false, true],
        body: ["", "  ", "Looks good"],
        post: ACTION_STATES,
        failure: [null, "Comments are off"],
      },
      (input) => {
        const view = composerViewOf(input);
        const ready = "ready" in view && view.ready;

        expect(ComposerView.$is("Picking")(view)).toBe(!input.targeted);
        expect(ComposerView.$is("Commenting")(view)).toBe(
          input.targeted && input.post === "pending"
        );
        expect(ComposerView.$is("Refused")(view)).toBe(input.targeted && input.post === "failed");
        expect(ready).toBe(input.targeted && input.post !== "pending" && input.body.trim() !== "");
      }
    );
  });
});

const UNSENT: ReadonlyArray<ReadonlyArray<string>> = [[], ["c-1"], ["c-2"], ["c-1", "c-2"]];

describe("Send N comments as a turn (19-10)", () => {
  test("a failure shows exactly while a Comment it was for still waits, never under Sending", () => {
    forEveryCombination(
      {
        unsent: UNSENT,
        send: ACTION_STATES,
        failure: [null, { message: "The Host refused", ids: ["c-1"] }],
      },
      (input) => {
        const view = sendBarOf(input);
        const pending = input.send === "pending";

        expect(SendBarView.$is("Sending")(view)).toBe(pending);
        expect(SendBarView.$is("Hidden")(view)).toBe(!pending && input.unsent.length === 0);
        expect(SendBarView.$is("Failed")(view)).toBe(
          !pending &&
            input.send === "failed" &&
            input.failure !== null &&
            input.unsent.includes("c-1")
        );
      }
    );
  });

  test("a batch that failed and then went, and new Comments that came, show no old failure", async () => {
    await sendBatch(SCOPE, ["c-1"], async () => "The Host refused");
    const send = commentSendOf(SCOPE);
    const failure = Option.getOrNull(send.context.error);

    expect(send.value).toBe("failed");
    expect(sendBarOf({ unsent: ["c-2"], send: send.value, failure })).toEqual(
      SendBarView.Ready({ count: 1 })
    );
  });

  test("Send pressed twice in one round dispatches once", async () => {
    let sent = 0;

    const send = () =>
      sendBatch(SCOPE, ["c-1"], async () => {
        sent += 1;

        return null;
      });

    await Promise.all([send(), send()]);

    expect(sent).toBe(1);
  });
});
