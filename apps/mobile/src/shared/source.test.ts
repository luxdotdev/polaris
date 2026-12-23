import { expect, setDefaultTimeout, test } from "bun:test";
import { WorkspaceId } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { openThread } from "../thread/controller.ts";
import { makeFakeHost, sessionId, snapshot, turn } from "../thread/daemon.testing.ts";
import { until, WAITING_TEST_MS } from "../thread/until.testing.ts";
import { teammateThreadSource } from "./source.ts";

setDefaultTimeout(WAITING_TEST_MS);

const ALL = new Set([
  "session.steer",
  "session.continuity",
  "review.risk-summary",
  "session.turn-paging",
]);

test("a Teammate's thread opens without asking for what only the owner keeps", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();
        const source = teammateThreadSource(host.live, ALL);
        const thread = openThread(source, sessionId, { draftDelayMs: 10 });
        const ended = turn(0, { checkpointAfter: "ref-0", checkpointAfterCommit: "c0" });

        yield* host.push(snapshot([{ turn: ended }]));
        yield* until(thread, (s) => s.fold?.turns.length === 1);
        thread.type("a draft stays on this phone");
        thread.seen([ended.id]);
        thread.dispose();

        // The source itself, so nothing here depends on when the thread would have asked.
        const query = { sessionId, workspaceId: WorkspaceId.make("w-1"), head: "c0" };
        expect(yield* Stream.runCollect(source.continuity)).toEqual([]);
        expect(yield* Stream.runCollect(source.findings(query))).toEqual([]);
        const refused = "Only the owner keeps this";
        expect(yield* Effect.flip(source.saveDraft(sessionId, "x"))).toMatchObject({
          message: refused,
        });
        expect(yield* Effect.flip(source.markRead(sessionId, ended.id))).toMatchObject({
          message: refused,
        });

        // A Share refuses drafts, read positions and Risk Summaries (SHARE_RPCS).
        expect(host.saved).toEqual([]);
        expect(host.reads).toEqual([]);
        expect(host.summariesAsked).toEqual([]);
      })
    )
  ));
