import { expect, test } from "bun:test";
import { Effect } from "effect";
import { git, initRepo } from "../../constellation/cleanup/repo.testing.ts";
import { tempDir } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { call, parent, setup, started, task } from "./subagents.testing.ts";

test("a new Subagent Worktree starts from the parent checkout's current HEAD", () => {
  const { repo } = initRepo(tempDir());
  const { composition, start } = setup({ repo, worktree: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;
        const store = yield* EventStore;
        const parentCheckout = (yield* store.model).sessions.get(parent)!.session.cwd;
        git(parentCheckout, "commit", "--allow-empty", "-m", "Parent's latest work");
        const head = git(parentCheckout, "rev-parse", "HEAD");
        expect(head).not.toBe(git(repo, "rev-parse", "HEAD"));

        const result = yield* call(client, { start: [{ ...task, worktree: true }] });
        const { sessionId } = started(result.structuredContent).started[0];
        yield* antigravity
          .awaitTurn(() => antigravity.latest(sessionId)?.turns.length === 1)
          .pipe(Effect.timeout("10 seconds"));
        const childCheckout = (yield* store.model).sessions.get(sessionId)!.session.cwd;
        expect(childCheckout).not.toBe(parentCheckout);
        expect(git(childCheckout, "rev-parse", "HEAD")).toBe(head);
      })
    ).pipe(Effect.provide(composition))
  );
});
