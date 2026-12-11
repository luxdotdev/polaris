/**
 * The agent tools across books (ADR 0146) through the real store, service and tool handlers:
 * reading a live, a removed and every book, writing a fix or a proposal into another book, and
 * the refusals that keep everything else in a record's own checkout.
 */
import { expect, test } from "bun:test";
import {
  DomainEvent,
  ReviewCheckout,
  ReviewCheckoutId,
  ReviewSubject,
  SessionId,
  VulnerabilityCheckout,
  Worktree,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect, type Schema } from "effect";
import { worktreeIdFor } from "../../engine/decider.ts";
import { EventStore } from "../../store/EventStore.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import {
  AT,
  FINDER,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  OUTSIDER,
  record,
  seed,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { sessionVulnerabilityTools } from "../sessions/vulnerabilities.ts";
import { idempotency } from "./idempotency.ts";
import { vulnerabilityTools } from "./vulnerabilities.ts";

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const LOGIN = "/code/ws-home.worktrees/fix-login";

const OLD = "/code/ws-home.worktrees/old-audit";

const LOGIN_SESSION = SessionId.make("s-login");

const OLD_SESSION = SessionId.make("s-old");

const REVIEWER = SessionId.make("s-review");

const REVIEW_PATH = "/code/ws-home.review/pr-1";

const worktreeAt = (id: WorktreeId, path: string, branch: string, sessionId: SessionId) => [
  DomainEvent.cases.WorktreeDetected.make({
    worktree: new Worktree({
      id,
      workspaceId: HOME,
      path,
      branch,
      head: "0123456789012345678901234567890123456789",
      createdBySessionId: sessionId,
      isMain: false,
    }),
  }),
  DomainEvent.cases.SessionCreated.make({
    session: fixtureSession(sessionId, HOME, "claude", "claude-opus-5-5", {
      cwd: path,
      worktreeId: id,
    }),
  }),
];

const reviewCheckout = [
  DomainEvent.cases.ReviewCheckoutOpened.make({
    checkout: new ReviewCheckout({
      id: ReviewCheckoutId.make("rc-1"),
      workspaceId: HOME,
      subject: ReviewSubject.cases.SessionTurns.make({
        sessionId: FINDER,
        firstTurnId: null,
        lastTurnId: null,
      }),
      path: REVIEW_PATH,
      state: "ready",
      blocked: null,
      head: "0123456789012345678901234567890123456789",
      mergeBase: "0123456789012345678901234567890123456789",
      latestHead: "0123456789012345678901234567890123456789",
      latestBase: "0123456789012345678901234567890123456789",
      reviewedHead: null,
      reviewedMergeBase: null,
      openedAt: AT,
      updatedAt: AT,
    }),
  }),
  DomainEvent.cases.SessionCreated.make({
    session: fixtureSession(REVIEWER, HOME, "claude", "claude-opus-5-5", {
      cwd: REVIEW_PATH,
      worktreeId: null,
    }),
  }),
];

/**
 * V-1 in the Workspace directory (S-1), V-2 in the live Worktree fix/login (S-2), V-3 in
 * old/audit (S-3), which is then removed.
 */
const books = Effect.gen(function* () {
  yield* seed;
  yield* commit(
    ...worktreeAt(worktreeIdFor(LOGIN), LOGIN, "fix/login", LOGIN_SESSION),
    ...worktreeAt(worktreeIdFor(OLD), OLD, "old/audit", OLD_SESSION),
    ...reviewCheckout
  );

  for (const [session, title, path] of [
    [FINDER, "Root flaw", "src/root.ts"],
    [LOGIN_SESSION, "Login flaw", "src/login.ts"],
    [OLD_SESSION, "Old audit flaw", "src/old.ts"],
  ] as const) {
    yield* start(session);
    yield* record(session, title, path);
    yield* finish(session);
  }

  yield* commit(
    DomainEvent.cases.WorktreeRemoved.make({ workspaceId: HOME, worktreeId: worktreeIdFor(OLD) })
  );
});

const toolsOf = (service: typeof Vulnerabilities.Service) => (sessionId: SessionId) => {
  const tools = vulnerabilityTools(
    { sessionId, ids: idempotency() },
    { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
  );

  return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.promise(async () => {
      const result = await tools.find((tool) => tool.name === name)!.call(input);

      return {
        error: result.isError === true,
        text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
      };
    });
};

const stored = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const all = yield* service.selected(HOME, VulnerabilityCheckout.cases.All.make({}));

  return all.book.vulnerabilities;
});

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

test("checkout reads the Workspace directory, a live and a removed Worktree, and every book; the default stays the caller's own", () =>
  run(
    Effect.gen(function* () {
      yield* books;
      const login = toolsOf(yield* Vulnerabilities)(LOGIN_SESSION);

      const answers = {
        own: yield* login("vulnerabilities", {}),
        workspace: yield* login("vulnerabilities", { checkout: "workspace" }),
        removed: yield* login("vulnerabilities", { checkout: "S-3" }),
        all: yield* login("vulnerabilities", { checkout: "all" }),
        unknown: yield* login("vulnerabilities", { checkout: "S-99" }),
        byId: yield* login("vulnerabilities", { id: "V-3" }),
        bySweep: yield* login("vulnerabilities", { sweep: "S-1" }),
      };

      const titles = (text: string) =>
        ["Root flaw", "Login flaw", "Old audit flaw"].filter((title) => text.includes(title));

      expect({
        own: titles(answers.own.text),
        workspace: titles(answers.workspace.text),
        removed: titles(answers.removed.text),
        all: titles(answers.all.text),
      }).toEqual({
        own: ["Login flaw"],
        workspace: ["Root flaw"],
        removed: ["Old audit flaw"],
        all: ["Root flaw", "Login flaw", "Old audit flaw"],
      });
      expect(answers.all.text).toContain("Checkouts holding records (3)");
      expect(answers.all.text).toContain("Worktree old/audit (S-3, removed)");
      expect(answers.all.text).toContain(" · in S-3");
      expect(answers.all.text).toContain(" · in workspace");
      expect(answers.unknown).toMatchObject({ error: true });
      expect(answers.unknown.text).toContain("E-CHECKOUT-UNKNOWN");
      expect(answers.byId.text).toContain("Old audit flaw");
      expect(answers.byId.text).toContain(
        "V-3 is in Worktree old/audit (S-3, removed), not your checkout"
      );
      expect(answers.bySweep).toMatchObject({ error: false });
      expect(answers.bySweep.text).toContain("S-1");
    })
  ));

test("E-UNKNOWN names the checkout that holds an id, and none for an id no book holds", () =>
  run(
    Effect.gen(function* () {
      yield* books;
      const login = toolsOf(yield* Vulnerabilities)(LOGIN_SESSION);
      const held = yield* login("vulnerabilities", { checkout: "workspace", id: "V-3" });
      const sweep = yield* login("vulnerabilities", { checkout: "workspace", sweep: "S-3" });
      const missing = yield* login("vulnerabilities", { id: "V-77" });

      expect(held).toMatchObject({ error: true });
      expect(held.text).toContain("E-UNKNOWN");
      expect(held.text).toContain("it is in Worktree old/audit (S-3, removed)");
      expect(held.text).toContain('vulnerabilities { id: "V-3", checkout: "S-3" }');
      expect(sweep.text).toContain('vulnerabilities { sweep: "S-3", checkout: "S-3" }');
      expect(missing.text).toContain("V-77 is not visible in this checkout");
      expect(missing.text).toContain("Call vulnerabilities to list the ones you can read here.");
    })
  ));

test("a fix and a dismissal proposal land in another book's record, stamped with the checkout they came from", () =>
  run(
    Effect.gen(function* () {
      yield* books;
      const login = toolsOf(yield* Vulnerabilities)(LOGIN_SESSION);

      const fixed = yield* login("vulnerability_record", {
        id: "V-1",
        fix: { commit: "0a1b2c3d", note: "Escaped the input" },
      });

      const proposed = yield* login("vulnerability_record", {
        id: "V-3",
        proposeDismissal: { reason: "mitigated", note: "The removed audit path is gone" },
      });

      const rows = yield* stored;
      const fix = rows.get(v(1))?.fixes.at(-1);
      const proposal = rows.get(v(3))?.proposedDismissal;

      expect(fixed).toMatchObject({ error: false });
      expect(fixed.text).toContain("Updated V-1 in the Workspace directory");
      expect(proposed).toMatchObject({ error: false });
      expect({
        fix: fix?.note,
        fixFrom: fix?.writtenFrom?._tag,
        proposal: proposal?.note,
        proposedBy: proposal?.sessionId,
        proposalFrom: proposal?.writtenFrom?._tag,
      }).toEqual({
        fix: "Escaped the input",
        fixFrom: "Worktree",
        proposal: "The removed audit path is gone",
        proposedBy: LOGIN_SESSION,
        proposalFrom: "Worktree",
      });
    })
  ));

test.each([
  ["proof", { id: "V-1", proof: [{ test: "test/root.test.ts" }] }],
  ["a suggested fix", { id: "V-1", suggestedFix: "Escape it" }],
  ["commits", { id: "V-1", commits: ["0a1b2c3d"] }],
  ["a fix with proof", { id: "V-1", fix: { note: "Patched" }, proof: [{ test: "t.ts" }] }],
  ["a merge into it", { id: "V-2", duplicateOf: "V-1" }],
  ["a merge of it", { id: "V-1", duplicateOf: "V-2" }],
] as const)(
  "%s on another book's record is refused E-OTHER-CHECKOUT and changes nothing",
  (_, input) =>
    run(
      Effect.gen(function* () {
        yield* books;
        const before = yield* stored;
        const login = toolsOf(yield* Vulnerabilities)(LOGIN_SESSION);
        const answer = yield* login("vulnerability_record", input);

        expect(answer).toMatchObject({ error: true });
        expect(answer.text).toContain("E-OTHER-CHECKOUT");
        expect(answer.text).toContain("V-1 is in the Workspace directory");
        expect(yield* stored).toEqual(before);
      })
    )
);

test("a new record that names another book's record as known, and noLongerFinds of one, stay refused", () =>
  run(
    Effect.gen(function* () {
      yield* books;
      const before = yield* stored;
      const login = toolsOf(yield* Vulnerabilities)(LOGIN_SESSION);
      yield* start(LOGIN_SESSION);

      const known = yield* login("vulnerability_record", {
        title: "Root flaw again",
        severity: "high",
        locations: [{ path: "src/root.ts" }],
        description: "The same flaw.",
        attackScenario: "The same attack.",
        known: "V-1",
      });

      const finished = yield* login("sweep_finish", {
        clean: [],
        notChecked: [],
        noLongerFinds: ["V-1"],
      });

      expect(known.text).toContain("E-OTHER-CHECKOUT");
      expect(finished.text).toContain("E-UNKNOWN");
      expect(finished.text).toContain("Leave V-1 out of noLongerFinds");
      expect((yield* stored).get(v(1))).toEqual(before.get(v(1)));
    })
  ));

test("a Review Checkout session is refused cross-book reads and writes; another Workspace's books stay out of reach", () =>
  run(
    Effect.gen(function* () {
      yield* books;
      const before = yield* stored;
      const as = toolsOf(yield* Vulnerabilities);
      const reviewer = as(REVIEWER);
      const outsider = as(OUTSIDER);

      const review = [
        yield* reviewer("vulnerabilities", { checkout: "all" }),
        yield* reviewer("vulnerabilities", { id: "V-1" }),
        yield* reviewer("vulnerability_record", { id: "V-1", fix: { note: "Patched" } }),
        yield* reviewer("vulnerability_record", {
          id: "V-2",
          proposeDismissal: { reason: "false-positive", note: "Not reachable" },
        }),
      ];

      const away = {
        checkout: yield* outsider("vulnerabilities", { checkout: "S-2" }),
        id: yield* outsider("vulnerabilities", { id: "V-2" }),
        all: yield* outsider("vulnerabilities", { checkout: "all" }),
        fix: yield* outsider("vulnerability_record", { id: "V-2", fix: { note: "Patched" } }),
      };

      for (const answer of review) {
        expect(answer.error).toBe(true);
        expect(answer.text).toContain("E-CHECKOUT-UNSUPPORTED");
      }

      expect(away.checkout.text).toContain("E-CHECKOUT-UNKNOWN");
      expect(away.id.text).toContain("E-UNKNOWN");
      expect(away.fix.text).toContain("E-UNKNOWN");

      for (const answer of Object.values(away)) {
        expect(answer.text).not.toContain("Login flaw");
        expect(answer.text).not.toContain("fix/login");
      }

      expect(yield* stored).toEqual(before);
    })
  ));
