/** `seenIn` past the wire's page of books: an agent names and finds every book (ADR 0146). */
import { expect, test } from "bun:test";
import {
  BOOKS_PAGE_MAX,
  DomainEvent,
  SessionId,
  Sweep,
  SweepId,
  VulnerabilityCheckout,
  Worktree,
} from "@polaris/protocol";
import { Effect } from "effect";
import { worktreeIdFor } from "../engine/decider.ts";
import { checkoutNamed, homeOf } from "../mcp/tools/vulnerabilitiesBooks.ts";
import { EventStore } from "../store/EventStore.ts";
import { v } from "./decider.testing.ts";
import {
  FINDER,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const worktreeAt = (n: number) => {
  const path = `/code/ws-home.worktrees/wt-${n}`;

  return new Worktree({
    id: worktreeIdFor(path),
    workspaceId: HOME,
    path,
    branch: `wt-${n}`,
    head: "0123456789012345678901234567890123456789",
    createdBySessionId: null,
    isMain: false,
  });
};

/** A finished Sweep `S-<n>` alone in Worktree `n`, newer than the first book's. */
const sweptIn = (n: number) => {
  const worktree = worktreeAt(n);
  const at = new Date(Date.UTC(2099, 0, 1, 10, n)).toISOString();

  return [
    DomainEvent.cases.WorktreeDetected.make({ worktree }),
    DomainEvent.cases.SweepStarted.make({
      sweep: new Sweep({
        id: SweepId.make(`S-${n}`),
        workspaceId: HOME,
        worktreeId: worktree.id,
        checkoutGeneration: 0,
        sessionId: FINDER,
        harness: "claude",
        model: "claude-opus-5-5",
        source: null,
        scope: "src",
        coverage: null,
        found: [],
        noLongerFound: [],
        fixed: [],
        startedAt: at,
        endedAt: at,
        pairing: null,
        loopOrigin: null,
      }),
    }),
  ];
};

const BOOKS = BOOKS_PAGE_MAX + 5;

const IN_FIRST = SessionId.make("s-first-worktree");

test("R1 finding 4: past the wire's page of books, an agent finds the oldest book's record and its handle", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const first = worktreeAt(1);
      const placement = { cwd: first.path, worktreeId: first.id };

      yield* commit([
        DomainEvent.cases.WorktreeDetected.make({ worktree: first }),
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(IN_FIRST, HOME, "claude", "claude-opus-5-5", placement),
        }),
      ]);
      yield* start(IN_FIRST);
      yield* record(IN_FIRST, "Oldest book's flaw");
      yield* finish(IN_FIRST);

      for (let n = 2; n <= BOOKS; n++) yield* commit(sweptIn(n));
      const service = yield* Vulnerabilities;
      const seen = yield* service.seenIn(FINDER, HOME, VulnerabilityCheckout.cases.All.make({}));
      const named = yield* checkoutNamed(seen, "S-1");

      expect(seen.books.books).toHaveLength(BOOKS + 1);
      expect(seen.books).toMatchObject({ booksTotal: BOOKS + 1, next: null });
      expect(homeOf(seen, v(1))?.handle).toBe("S-1");
      expect(named).toEqual(
        VulnerabilityCheckout.cases.Worktree.make({
          worktreeId: first.id,
          generation: 0,
          identity: null,
        })
      );
    }).pipe(Effect.provide(layerAt(":memory:")))
  ));
