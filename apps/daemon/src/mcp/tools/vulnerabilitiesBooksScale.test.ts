/**
 * The agent tools across many books (ADR 0146): every book counts and resolves past the first
 * page, one read indexes its books once, and the text says what it cut.
 */
import { expect, test } from "bun:test";
import { DomainEvent, SessionId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { worktreeIdFor } from "../../engine/decider.ts";
import {
  FINDER,
  finish,
  HOME,
  record,
  seed,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { commit, run, toolsOf, worktreeAt } from "./vulnerabilitiesBooks.testing.ts";

const BOOKS = 105;

/** 105 removed Worktrees, each with one Sweep (S-n) and one record (V-n). */
const manyBooks = Effect.gen(function* () {
  yield* seed;

  for (let n = 1; n <= BOOKS; n++) {
    const path = `/code/ws-home.worktrees/audit-${n}`;
    const session = SessionId.make(`s-audit-${n}`);

    yield* commit(...worktreeAt(worktreeIdFor(path), path, `audit/${n}`, session));
    yield* start(session);
    yield* record(session, `Flaw ${n}`, `src/f${n}.ts`);
    yield* finish(session);
    yield* commit(
      DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: worktreeIdFor(path) })
    );
  }
});

/** Count placement entries visited, including traversals of a cached placement array. */
const everyBook = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const reads = { visits: 0, total: 0, calls: 0 };

  const wrapped: typeof service = {
    ...service,
    seenIn: (sessionId, workspaceId, checkout) =>
      Effect.gen(function* () {
        const seen = yield* service.seenIn(sessionId, workspaceId, checkout);

        reads.calls++;
        reads.total += seen.placements.length;

        const placements = [...seen.placements];

        for (const [index, placement] of placements.entries())
          Object.defineProperty(placements, index, {
            get: () => {
              reads.visits++;

              return placement;
            },
          });

        return { ...seen, placements };
      }).pipe(Effect.orDie),
  };

  return { as: toolsOf(wrapped), reads };
});

test("books past the first hundred resolve by handle, name their records' home and count in full", () =>
  run(
    Effect.gen(function* () {
      yield* manyBooks;
      const { as } = yield* everyBook;
      const finder = as(FINDER);

      const answers = {
        oldest: yield* finder("vulnerabilities", { checkout: "S-1" }),
        byId: yield* finder("vulnerabilities", { id: "V-1" }),
        elsewhere: yield* finder("vulnerabilities", { checkout: "workspace", id: "V-1" }),
        all: yield* finder("vulnerabilities", { checkout: "all" }),
        most: yield* finder("vulnerabilities", { checkout: "all", limit: 100 }),
      };

      expect(answers.oldest.text).toContain("Flaw 1 ");
      expect(answers.byId.text).toContain(
        "V-1 is in Worktree audit/1 (S-1, removed), not your checkout"
      );
      expect(answers.elsewhere.text).toContain("it is in Worktree audit/1 (S-1, removed)");
      expect(answers.all.text).toContain(`Checkouts holding records (${BOOKS})`);
      expect(answers.all.text).toContain(
        `… and ${BOOKS - 30} more checkouts: pass limit (up to 100) to list more`
      );
      expect(answers.most.text).toContain(`… and ${BOOKS - 100} more checkouts: read one by`);
      expect(answers.all.view).toMatchObject({ checkout: "all", booksTotal: BOOKS });
    })
  ));

test("one read across every book reads each placement a bounded number of times", () =>
  run(
    Effect.gen(function* () {
      yield* manyBooks;
      const { as, reads } = yield* everyBook;

      const answer = yield* as(FINDER)("vulnerabilities", { checkout: "all", limit: 100 });

      expect(answer.error).toBe(false);
      expect(answer.view).toMatchObject({ checkout: "all", booksTotal: BOOKS, total: BOOKS });
      expect(reads).toEqual({ calls: 1, total: BOOKS, visits: BOOKS });
    })
  ));

test("a book's label past the view's bounds is clipped, not refused", () =>
  run(
    Effect.gen(function* () {
      yield* seed;
      const path = "/code/ws-home.worktrees/long";
      const session = SessionId.make("s-long");

      yield* commit(...worktreeAt(worktreeIdFor(path), path, `b/${"x".repeat(2005)}`, session));
      yield* start(session);
      yield* record(session, "Long branch flaw", "src/long.ts");

      const answer = yield* toolsOf(yield* Vulnerabilities)(FINDER)("vulnerabilities", {
        checkout: "all",
      });

      expect(answer.error).toBe(false);

      const { books } = Schema.decodeUnknownSync(
        Schema.Struct({
          books: Schema.Tuple([Schema.Struct({ handle: Schema.String, label: Schema.String })]),
        })
      )(answer.view);

      expect(books[0].handle).toBe("S-1");
      expect(books[0].label).toMatch(/^Worktree b\/x{1,2004}…$/u);
    })
  ));

test("an invalid checkout says what a checkout is and how to list them", () =>
  run(
    Effect.gen(function* () {
      yield* seed;

      const answer = yield* toolsOf(yield* Vulnerabilities)(FINDER)("vulnerabilities", {
        checkout: "feat/x",
      });

      expect(answer.text).toContain(
        `"all", "workspace", or a checkout's handle: the id of a Sweep run there, such as "S-12" (vulnerabilities { checkout: "all" } lists them)`
      );
      expect(answer.text).not.toContain("a string a string");
    })
  ));
