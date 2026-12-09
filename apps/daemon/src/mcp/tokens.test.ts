import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AttemptId,
  ConstellationId,
  DomainEvent,
  SessionId,
  TaskId,
  WorkspaceId,
} from "@polaris/protocol";
import { draft } from "../engine/constellation.testing.ts";
import { McpBinding } from "./binding.ts";
import { revokeMcpBindings } from "./revoke.ts";
import { Effect } from "effect";
import { McpTokens } from "./tokens.ts";
import { fakeCommands, leadBinding, workerBinding } from "./testing.ts";
import { constellationTools } from "./tools.ts";

test("only token hashes persist; restart keeps credentials and revocation", async () => {
  const root = newTempDir("polaris-mcp-", { short: true });
  const path = join(root, "tokens.sqlite");

  const plainBinding = McpBinding.cases.Plain.make({
    sessionId: SessionId.make("plain"),
    constellationId: leadBinding.constellationId,
    workspaceId: WorkspaceId.make("workspace"),
  });

  try {
    const issued = await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const worker = yield* tokens.issue(workerBinding);
        const lead = yield* tokens.issue(leadBinding);
        const plain = yield* tokens.issue(plainBinding);
        expect(worker).toMatch(/^[a-f0-9]{64}$/);
        expect(yield* tokens.authenticate(worker)).toEqual(workerBinding);
        expect(yield* tokens.authenticate("bad-token")).toBeNull();
        expect(yield* tokens.authenticate("0".repeat(64))).toBeNull();

        return { worker, lead, plain };
      }).pipe(Effect.provide(McpTokens.layer(path)))
    );

    const disk = readFileSync(path);
    expect(disk.includes(Buffer.from(issued.worker))).toBe(false);
    expect(disk.includes(Buffer.from(issued.lead))).toBe(false);
    expect(disk.includes(Buffer.from(issued.plain))).toBe(false);

    // Windows has no mode bits; the file's ACL is ENG-314's.
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        expect(yield* tokens.authenticate(issued.worker)).toEqual(workerBinding);
        yield* tokens.revokeAttempt(workerBinding.attemptId);
        expect(yield* tokens.authenticate(issued.worker)).toBeNull();
        expect(yield* tokens.authenticate(issued.lead)).toEqual(leadBinding);
        expect(yield* tokens.authenticate(issued.plain)).toEqual(plainBinding);
        yield* tokens.revokeSession(leadBinding.sessionId);
        yield* tokens.revokeSession(plainBinding.sessionId);
      }).pipe(Effect.provide(McpTokens.layer(path)))
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        expect(yield* tokens.authenticate(issued.lead)).toBeNull();
        expect(yield* tokens.authenticate(issued.worker)).toBeNull();
        expect(yield* tokens.authenticate(issued.plain)).toBeNull();
      }).pipe(Effect.provide(McpTokens.layer(path)))
    );
  } finally {
    removeTempDir(root);
  }
});

test("committed lifecycle events revoke only matching bindings, keep a closed Lead and replay safely", async () => {
  const root = newTempDir("polaris-mcp-events-", { short: true });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const worker = yield* tokens.issue(workerBinding);
        const lead = yield* tokens.issue(leadBinding);

        const settled = DomainEvent.cases.AttemptSettled.make({
          constellationId: workerBinding.constellationId,
          attemptId: workerBinding.attemptId,
          attemptRevision: 2,
          revision: 4,
          outcome: "failed",
          reason: "Harness failed",
        });

        yield* revokeMcpBindings(settled);
        yield* revokeMcpBindings(settled);
        expect(yield* tokens.authenticate(worker)).toBeNull();
        expect(yield* tokens.authenticate(lead)).toEqual(leadBinding);
        yield* revokeMcpBindings(
          DomainEvent.cases.LeadChanged.make({
            constellationId: leadBinding.constellationId,
            revision: 5,
            from: leadBinding.sessionId,
            to: SessionId.make("new-lead"),
            summary: "Continue",
          })
        );
        expect(yield* tokens.authenticate(lead)).toBeNull();
        const archived = yield* tokens.issue(workerBinding);
        yield* revokeMcpBindings(
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: workerBinding.sessionId,
            state: "archived",
            reason: null,
          })
        );
        expect(yield* tokens.authenticate(archived)).toBeNull();
        const archivedLead = yield* tokens.issue(leadBinding);
        const archivedWorker = yield* tokens.issue(workerBinding);

        const archive = DomainEvent.cases.ConstellationStateChanged.make({
          constellationId: leadBinding.constellationId,
          revision: 6,
          state: "archived",
        });

        yield* revokeMcpBindings(archive);
        expect(yield* tokens.authenticate(archivedWorker)).toBeNull();

        const closed = yield* tokens.authenticate(archivedLead);

        const next = ConstellationId.make(
          closed !== null && McpBinding.isAnyOf(["Lead"])(closed) ? (closed.next ?? "") : ""
        );

        expect(next).not.toBe(leadBinding.constellationId);
        expect(closed).toEqual(McpBinding.cases.Lead.make({ ...leadBinding, next }));
        yield* revokeMcpBindings(archive);
        expect(yield* tokens.authenticate(archivedLead)).toEqual(closed);
        yield* tokens.advanceLeads(leadBinding.sessionId, ConstellationId.make("other"));
        expect(yield* tokens.authenticate(archivedLead)).toEqual(closed);
        yield* tokens.advanceLeads(leadBinding.sessionId, next);
        expect(yield* tokens.authenticate(archivedLead)).toEqual(
          McpBinding.cases.Lead.make({
            sessionId: leadBinding.sessionId,
            constellationId: next,
          })
        );
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("a sent-back worker's URL answers for its next Attempt in the same session, and only there", async () => {
  const root = newTempDir("polaris-mcp-continue-", { short: true });
  const constellationId = workerBinding.constellationId;

  const rejected = (attemptId: AttemptId) =>
    DomainEvent.cases.AttemptRejected.make({
      constellationId,
      attemptId,
      attemptRevision: 3,
      revision: 7,
      reason: "Add the regression test.",
      by: "lead",
    });

  const started = (id: string, sessionId: SessionId) =>
    DomainEvent.cases.AttemptStarted.make({
      constellationId,
      revision: 8,
      attempt: draft(TaskId.make("A1"), id, sessionId),
    });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const worker = yield* tokens.issue(workerBinding);
        const originalTurn = yield* tokens.workerRetryGuard(worker);
        expect(yield* originalTurn.canRetry).toBe(true);

        const other = yield* tokens.issue(
          McpBinding.cases.Worker.make({ ...workerBinding, sessionId: SessionId.make("other") })
        );

        yield* revokeMcpBindings(rejected(workerBinding.attemptId));
        expect(yield* tokens.authenticate(worker)).toBeNull();
        expect(yield* tokens.revocation(worker)).toBe("sent-back");

        // The next Attempt went to another session: this one stays closed.
        yield* revokeMcpBindings(started("attempt-2", SessionId.make("fresh")));
        expect(yield* tokens.authenticate(worker)).toBeNull();

        yield* revokeMcpBindings(rejected(AttemptId.make("attempt-2")));
        yield* revokeMcpBindings(started("attempt-3", workerBinding.sessionId));
        expect(yield* tokens.authenticate(worker)).toEqual(
          McpBinding.cases.Worker.make({
            ...workerBinding,
            attemptId: AttemptId.make("attempt-3"),
          })
        );
        expect(yield* tokens.revocation(worker)).toBeNull();
        // A session's tools never move to another session's Attempt.
        expect(yield* tokens.authenticate(other)).toBeNull();
        expect(yield* originalTurn.canRetry).toBe(false);
        expect(yield* (yield* tokens.workerRetryGuard(worker)).canRetry).toBe(true);

        // An archived session is not revived by a later Attempt.
        yield* revokeMcpBindings(
          DomainEvent.cases.SessionStateChanged.make({
            sessionId: workerBinding.sessionId,
            state: "archived",
            reason: null,
          })
        );
        yield* revokeMcpBindings(started("attempt-4", workerBinding.sessionId));
        expect(yield* tokens.authenticate(worker)).toBeNull();
        expect(yield* tokens.revocation(worker)).toBe("session-archived");
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("a Navigator start rebinds the caller, completion leaves it, and its release returns it to Plain", async () => {
  const root = newTempDir("polaris-mcp-nav-", { short: true });
  const session = SessionId.make("navigator");
  const workspaceId = WorkspaceId.make("workspace");
  const started = ConstellationId.make("started");

  const plain = McpBinding.cases.Plain.make({
    sessionId: session,
    constellationId: started,
    workspaceId,
  });

  const navigator = McpBinding.cases.Navigator.make({
    sessionId: session,
    constellationId: started,
    workspaceId,
  });

  const released = DomainEvent.cases.NavigatorReleased.make({
    constellationId: started,
    revision: 9,
    sessionId: session,
    reason: "completed",
  });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const token = yield* tokens.issue(plain);
        const other = yield* tokens.issue({ ...plain, sessionId: SessionId.make("other") });

        yield* tokens.navigate(session, started, workspaceId);
        expect(yield* tokens.authenticate(token)).toEqual(navigator);
        expect((yield* tokens.authenticate(other))?._tag).toBe("Plain");

        // Completion closes Lead bindings; the Navigator waits for its own release event.
        yield* revokeMcpBindings(
          DomainEvent.cases.ConstellationStateChanged.make({
            constellationId: started,
            revision: 8,
            state: "completed",
          })
        );
        expect(yield* tokens.authenticate(token)).toEqual(navigator);

        yield* revokeMcpBindings(released);
        const after = yield* tokens.authenticate(token);
        expect(after?._tag).toBe("Plain");
        expect(after).toMatchObject({ sessionId: session, workspaceId });
        expect(after?.constellationId).not.toBe(started);

        if (after === null) throw new Error("Navigator token was revoked instead of rebound");

        const tools = constellationTools(after, fakeCommands().commands).map((tool) => tool.name);

        expect(tools).toContain("notify");
        expect(tools).not.toContain("message_user");

        // A replayed release leaves the fresh Plain binding alone.
        yield* revokeMcpBindings(released);
        expect(yield* tokens.authenticate(token)).toEqual(after);
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("a closed Lead that starts its next Constellation with a Navigator becomes its Navigator", async () => {
  const root = newTempDir("polaris-mcp-nav-lead-", { short: true });
  const next = ConstellationId.make("next");
  const workspaceId = WorkspaceId.make("workspace");

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const token = yield* tokens.issue(McpBinding.cases.Lead.make({ ...leadBinding, next }));

        yield* tokens.navigate(
          leadBinding.sessionId,
          ConstellationId.make("elsewhere"),
          workspaceId
        );
        expect((yield* tokens.authenticate(token))?._tag).toBe("Lead");

        yield* tokens.navigate(leadBinding.sessionId, next, workspaceId);
        expect(yield* tokens.authenticate(token)).toEqual(
          McpBinding.cases.Navigator.make({
            sessionId: leadBinding.sessionId,
            constellationId: next,
            workspaceId,
          })
        );
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("a Plain session's URL answers as Lead once the Constellation it started commits (ENG-1235)", async () => {
  const root = newTempDir("polaris-mcp-plain-", { short: true });
  const started = ConstellationId.make("started");

  const plain = (constellationId: ConstellationId) =>
    McpBinding.cases.Plain.make({
      sessionId: SessionId.make("plain"),
      constellationId,
      workspaceId: WorkspaceId.make("workspace"),
    });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const starter = yield* tokens.issue(plain(started));
        const other = yield* tokens.issue(plain(ConstellationId.make("unstarted")));
        yield* tokens.advanceLeads(SessionId.make("plain"), started);
        expect(yield* tokens.authenticate(starter)).toEqual(
          McpBinding.cases.Lead.make({
            sessionId: SessionId.make("plain"),
            constellationId: started,
          })
        );
        expect(yield* tokens.authenticate(other)).toEqual(plain(ConstellationId.make("unstarted")));
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});
