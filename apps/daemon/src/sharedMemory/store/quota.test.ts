import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Lesson,
  LessonRevision,
  RequestId,
  SessionId,
  SHARED_MEMORY_LIMITS,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import {
  type LessonMutation,
  type MemoryAgent,
  type MemoryWriteGuard,
  SharedMemory,
} from "../service.ts";
import { lessonStorePath } from "./database.ts";
import { sharedMemoryLayer } from "./index.ts";
import type { StoreBudget } from "./quota.ts";

const sessionId = SessionId.make("release-agent");

const agent: MemoryAgent = {
  kind: "agent",
  context: {
    sessionId,
    workspaceId: WorkspaceId.make("release"),
    sourceTurn: { sessionId, turnId: TurnId.make("release-turn") },
  },
};

const nextTurn: MemoryAgent = {
  ...agent,
  context: { ...agent.context, sourceTurn: { sessionId, turnId: TurnId.make("next-turn") } },
};

const owner = { kind: "user" } as const;

const guard: MemoryWriteGuard = (write) => write(() => {});

const first = { title: "Release checklist", body: "Confirm the checksum." };

const second = { title: "Publish notes", body: "Use the template." };

const third = { title: "Revision notes", body: "Include the target version." };

const applied = <A>(result: LessonMutation<A>) => {
  if (result.kind !== "applied") throw new Error("Expected an applied change");

  return result.value;
};

const pending = <A>(result: LessonMutation<A>) => {
  if (result.kind !== "approval-required") throw new Error("Expected a pending Approval");

  return result.change;
};

const fixture = async (use: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), "polaris-lesson-budget-"));

  try {
    await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** Shares wide enough that one Workspace alone can reach the Host totals a test sets. */
const wideShare = {
  workspaceLessons: 256,
  workspaceGuards: 4_096,
  workspaceRequests: 4_096,
  sessionRequests: 1_024,
};

const run = <A, E>(
  root: string,
  limits: Partial<StoreBudget>,
  use: (store: SharedMemory["Service"]) => Effect.Effect<A, E>
) =>
  Effect.runPromise(
    Effect.provide(SharedMemory.use(use), sharedMemoryLayer(root, { ...wideShare, ...limits }))
  );

const ref = ({ id, revision }: Pick<Lesson, "id" | "revision">) => ({
  id,
  expectedRevision: revision,
});

test("forget frees an active slot without reusing the ID or losing its receipt", () =>
  fixture(async (root) => {
    const limits = { lessons: 1 };
    const requestId = RequestId.make("save-checklist");
    const input = { ...first, requestId };
    const host = { ...second, scope: "host" as const, requestId: RequestId.make("host-notes") };

    const saved = await run(root, limits, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, input, guard));
        expect((yield* Effect.flip(store.create(agent, second, guard))).reason).toBe("capacity");
        expect((yield* Effect.flip(store.create(agent, host, guard))).reason).toBe("capacity");
        yield* store.forget(owner, ref(saved), guard);

        return saved;
      })
    );

    await run(root, limits, (store) =>
      Effect.gen(function* () {
        expect(yield* store.create(agent, input, guard)).toEqual({
          kind: "replayed",
          value: { id: saved.id, revision: saved.revision },
        });
        expect((yield* Effect.flip(store.create(agent, first, guard))).reason).toBe("protected");
        const replacement = applied(yield* store.create(agent, second, guard));
        expect(replacement.id).not.toBe(saved.id);
        expect((yield* store.search(agent, {})).lessons.map(({ id }) => id)).toEqual([
          replacement.id,
        ]);
      })
    );
  }));

test("a history refusal rolls back the agent's revision, index and receipt; owner forget still works", () =>
  fixture((root) =>
    run(root, { requests: 2 }, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));

        const updated = applied(
          yield* store.revise(
            agent,
            { ...ref(saved), ...second, requestId: RequestId.make("notes") },
            guard
          )
        );

        const input = { ...ref(updated), ...third, requestId: RequestId.make("version-notes") };
        expect((yield* Effect.flip(store.revise(agent, input, guard))).reason).toBe("capacity");
        expect((yield* Effect.flip(store.revise(agent, input, guard))).reason).toBe("capacity");
        expect(yield* store.read(agent, { id: saved.id })).toEqual(updated);
        expect((yield* store.search(agent, { query: "version" })).lessons).toEqual([]);
        expect(
          (yield* store.search(agent, { query: "template" })).lessons.map(({ id }) => id)
        ).toEqual([saved.id]);

        const forget = { ...ref(updated), requestId: RequestId.make("remove-notes") };
        const receipt = applied(yield* store.forget(owner, forget, guard));
        expect(applied(yield* store.forget(owner, forget, guard))).toEqual(receipt);
        expect((yield* store.search(agent, { query: "template" })).lessons).toEqual([]);
        expect((yield* Effect.flip(store.create(agent, second, guard))).reason).toBe("protected");
      })
    )
  ));

test.each([
  ["the lesson's revisions", { revision: 2 }],
  ["the Host's request rows", { requests: 2 }],
  ["the Host's guard hashes", { guards: 2 }],
] as const)("the owner still corrects a lesson after agents spent %s", (_name, limits) =>
  fixture((root) =>
    run(root, limits, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));

        const updated = applied(
          yield* store.revise(
            agent,
            { ...ref(saved), ...first, requestId: RequestId.make("agent-edit") },
            guard
          )
        );

        const input = { ...ref(updated), ...second, requestId: RequestId.make("owner-edit") };
        const corrected = applied(yield* store.revise(owner, input, guard));
        expect(applied(yield* store.revise(owner, input, guard))).toEqual(corrected);
        const again = applied(yield* store.revise(owner, { ...ref(corrected), ...third }, guard));
        expect(yield* store.read(agent, { id: saved.id })).toMatchObject({
          ...third,
          revision: 4,
          protection: "user-protected",
        });

        // The budget still holds for the agent, and the owner's older text stays protected.
        const agentEdit = { ...ref(again), ...first, requestId: RequestId.make("agent-again") };
        expect((yield* Effect.flip(store.revise(agent, agentEdit, guard))).reason).toBe("capacity");
        expect((yield* Effect.flip(store.create(agent, second, guard))).reason).toBe("protected");
        yield* store.forget(owner, ref(again), guard);
      })
    )
  )
);

test("a protected revision opens an Approval only if its new guard hashes fit", () =>
  fixture((root) =>
    run(root, { guards: 6, requests: 2 }, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));
        const corrected = applied(yield* store.revise(owner, { ...ref(saved), ...second }, guard));
        const requestId = RequestId.make("review-correction");
        const update = { ...ref(corrected), requestId };
        expect(
          (yield* Effect.flip(store.revise(agent, { ...update, ...third }, guard))).reason
        ).toBe("capacity");
        const change = pending(yield* store.revise(agent, { ...update, ...second }, guard));
        const revised = yield* store.applyApproved(agent, change, requestId, guard);
        expect(yield* store.read(agent, { id: saved.id })).toMatchObject({
          revision: revised.revision,
          protection: "user-protected",
          body: second.body,
        });
      })
    )
  ));

test("an ordinary Host revision reserves only the superseded lesson's new guard hashes", () =>
  fixture((root) =>
    run(root, { guards: 4 }, (store) =>
      Effect.gen(function* () {
        const createId = RequestId.make("host-checklist");

        const created = pending(
          yield* store.create(agent, { ...first, scope: "host", requestId: createId }, guard)
        );

        const saved = yield* store.applyApproved(agent, created, createId, guard);
        const requestId = RequestId.make("host-revision");

        const revised = pending(
          yield* store.revise(agent, { ...ref(saved), ...second, requestId }, guard)
        );

        yield* store.applyApproved(agent, revised, requestId, guard);
        expect(yield* store.read(agent, { id: saved.id })).toMatchObject({
          ...second,
          revision: 2,
          protection: "ordinary",
        });
      })
    )
  ));

test("completed receipts and abandoned reservations share a durable budget", () =>
  fixture(async (root) => {
    const limits = { requests: 4 };
    const local = { ...first, requestId: RequestId.make("save-checklist") };
    const host = { ...second, scope: "host" as const, requestId: RequestId.make("host-notes") };

    const { saved, change } = await run(root, limits, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, local, guard));
        const change = pending(yield* store.create(agent, host, guard));

        return { saved, change };
      })
    );

    await run(root, limits, (store) =>
      Effect.gen(function* () {
        expect(
          (yield* Effect.flip(store.applyApproved(agent, change, host.requestId, guard))).reason
        ).toBe("conflict");
        expect((yield* Effect.flip(store.create(agent, host, guard))).reason).toBe("conflict");

        const alternate = {
          ...third,
          scope: "host" as const,
          requestId: RequestId.make("host-version"),
        };

        expect((yield* Effect.flip(store.create(agent, alternate, guard))).reason).toBe("conflict");
        expect((yield* Effect.flip(store.create(nextTurn, alternate, guard))).reason).toBe(
          "capacity"
        );
        const other = { ...third, requestId: RequestId.make("local-version") };
        expect((yield* Effect.flip(store.create(agent, other, guard))).reason).toBe("capacity");
        const unkeyed = applied(yield* store.create(agent, third, guard));
        expect(yield* store.create(agent, local, guard)).toEqual({
          kind: "replayed",
          value: { id: saved.id, revision: saved.revision },
        });
        yield* store.forget(
          owner,
          { ...ref(unkeyed), requestId: RequestId.make("remove-version") },
          guard
        );
        expect((yield* store.search(agent, {})).lessons.map(({ id }) => id)).toEqual([saved.id]);
      })
    );
  }));

test("the approval-turn migration preserves legacy receipts and exact abandoned requests", () =>
  fixture(async (root) => {
    const local = { ...first, requestId: RequestId.make("legacy-save") };
    const host = { ...second, scope: "host" as const, requestId: RequestId.make("legacy-review") };

    const saved = await run(root, {}, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, local, guard));
        pending(yield* store.create(agent, host, guard));

        return saved;
      })
    );

    using db = new Database(lessonStorePath(root));
    db.exec(
      "DROP INDEX requests_session; DROP INDEX requests_saved_at; ALTER TABLE requests DROP COLUMN session; ALTER TABLE requests DROP COLUMN saved_at; DROP INDEX requests_workspace; ALTER TABLE requests DROP COLUMN workspace; DROP INDEX requests_approval_turn; ALTER TABLE requests DROP COLUMN approval_turn; PRAGMA user_version = 1;"
    );

    await run(root, {}, (store) =>
      Effect.gen(function* () {
        expect(yield* store.create(agent, local, guard)).toEqual({
          kind: "replayed",
          value: { id: saved.id, revision: saved.revision },
        });
        expect((yield* Effect.flip(store.create(agent, host, guard))).reason).toBe("conflict");
        const input = { ...host, requestId: RequestId.make("fresh-review") };
        const draft = pending(yield* store.create(agent, input, guard));
        yield* store.applyApproved(agent, draft, input.requestId, guard);

        const another = {
          ...third,
          scope: "host" as const,
          requestId: RequestId.make("separate-review"),
        };

        expect(pending(yield* store.create(agent, another, guard)).kind).toBe("create");
      })
    );
  }));

test("an Approval completion rechecks the last lesson slot and does not complete on refusal", () =>
  fixture((root) =>
    run(root, { lessons: 1 }, (store) =>
      Effect.gen(function* () {
        const input = {
          ...first,
          scope: "host" as const,
          requestId: RequestId.make("host-checklist"),
        };

        const change = pending(yield* store.create(agent, input, guard));
        const saved = applied(yield* store.create(agent, second, guard));
        expect(
          (yield* Effect.flip(store.applyApproved(agent, change, input.requestId, guard))).reason
        ).toBe("capacity");
        expect((yield* Effect.flip(store.create(agent, input, guard))).reason).toBe("conflict");
        expect((yield* store.search(agent, {})).lessons.map(({ id }) => id)).toEqual([saved.id]);
      })
    )
  ));

test("Approval completion reuses its reserved request row and leaves room for an owner forget receipt", () =>
  fixture((root) =>
    run(root, { requests: 2 }, (store) =>
      Effect.gen(function* () {
        const input = {
          ...first,
          scope: "host" as const,
          requestId: RequestId.make("host-checklist"),
        };

        const change = pending(yield* store.create(agent, input, guard));
        const saved = yield* store.applyApproved(agent, change, input.requestId, guard);
        yield* store.forget(
          owner,
          { ...ref(saved), requestId: RequestId.make("remove-checklist") },
          guard
        );
        expect(yield* store.applyApproved(agent, change, input.requestId, guard)).toEqual({
          id: saved.id,
          revision: saved.revision,
        });
      })
    )
  ));

test("the revision ceiling includes requestless edits and leaves a final revision for forget", () =>
  fixture((root) =>
    run(root, { revision: 2 }, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));
        const updated = applied(yield* store.revise(agent, { ...ref(saved), ...first }, guard));
        expect(
          (yield* Effect.flip(store.revise(agent, { ...ref(updated), ...first }, guard))).reason
        ).toBe("capacity");
        const forgotten = applied(yield* store.forget(owner, ref(updated), guard));
        expect(forgotten.revision).toBe(LessonRevision.make(3));
      })
    )
  ));

test("an over-budget existing store preserves its protections and owner forget", () =>
  fixture(async (root) => {
    const saved = await run(root, {}, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));

        return applied(yield* store.revise(owner, { ...ref(saved), ...second }, guard));
      })
    );

    await run(root, { revision: 1, guards: 2, requests: 1 }, (store) =>
      Effect.gen(function* () {
        expect(yield* store.read(agent, { id: saved.id })).toEqual(saved);
        const forget = { ...ref(saved), requestId: RequestId.make("remove-notes") };
        expect(applied(yield* store.forget(owner, forget, guard)).revision).toBe(
          LessonRevision.make(3)
        );
        expect((yield* store.search(agent, {})).lessons).toEqual([]);
        expect((yield* Effect.flip(store.create(agent, first, guard))).reason).toBe("protected");
      })
    );
  }));

test("store boundary rejects oversized Approval content without retaining its request", () =>
  fixture((root) =>
    run(root, { requests: 2 }, (store) =>
      Effect.gen(function* () {
        const input = {
          ...first,
          scope: "host" as const,
          requestId: RequestId.make("host-checklist"),
        };

        const oversized = { ...input, body: "x".repeat(SHARED_MEMORY_LIMITS.body + 1) };
        expect((yield* Effect.flip(store.create(agent, oversized, guard))).reason).toBe("storage");
        expect(pending(yield* store.create(agent, input, guard)).kind).toBe("create");
      })
    )
  ));

test("a Workspace at its share still reads, forgets and frees a slot; the Host's room doesn't help it", () =>
  fixture((root) =>
    run(root, { workspaceLessons: 1 }, (store) =>
      Effect.gen(function* () {
        const saved = applied(yield* store.create(agent, first, guard));
        expect((yield* Effect.flip(store.create(nextTurn, second, guard))).reason).toBe("capacity");
        expect((yield* store.search(agent, {})).lessons.map(({ id }) => id)).toEqual([saved.id]);
        yield* store.forget(agent, ref(saved), guard);
        expect(applied(yield* store.create(nextTurn, second, guard)).title).toBe(second.title);
      })
    )
  ));

test("a Workspace over its share after an upgrade can still have its agents forget lessons", () =>
  fixture(async (root) => {
    const saved = await run(root, {}, (store) =>
      Effect.gen(function* () {
        applied(yield* store.create(agent, first, guard));
        applied(yield* store.create(agent, third, guard));

        return applied(yield* store.create(agent, second, guard));
      })
    );

    await run(root, { workspaceLessons: 1 }, (store) =>
      Effect.gen(function* () {
        const edit = { ...ref(saved), ...second };
        expect((yield* Effect.flip(store.revise(agent, edit, guard))).reason).toBe("capacity");
        yield* store.forget(agent, ref(saved), guard);
        expect((yield* store.search(agent, {})).lessons).toHaveLength(2);
      })
    );
  }));

test("the owner's receipts for a Workspace lesson count towards that Workspace's share", () =>
  fixture((root) =>
    run(root, { workspaceRequests: 3 }, (store) =>
      Effect.gen(function* () {
        const input = { ...first, requestId: RequestId.make("save") };
        const saved = applied(yield* store.create(agent, input, guard));
        const forget = { ...ref(saved), requestId: RequestId.make("owner-forget") };
        yield* store.forget(owner, forget, guard);

        const again = { ...second, requestId: RequestId.make("save-again") };
        expect((yield* Effect.flip(store.create(agent, again, guard))).reason).toBe("capacity");
      })
    )
  ));

test("one Agent Session that saves and forgets until refused leaves other Workspaces able to write", () =>
  fixture((root) => {
    // The session's own share is out of the way, so the Workspace's is the one reached.
    const limits = { lessons: 30, revision: 5, guards: 100, requests: 80, sessionRequests: 80 };

    const program = SharedMemory.use((store) =>
      Effect.gen(function* () {
        const cycle = (round: number) =>
          Effect.gen(function* () {
            const asked = (name: string) => ({ requestId: RequestId.make(`${name}-${round}`) });
            const content = { title: `Note ${round}`, body: `Text ${round}`, ...asked("save") };
            const saved = applied(yield* store.create(agent, content, guard));
            yield* store.forget(agent, { ...ref(saved), ...asked("forget") }, guard);
          });

        const refused = yield* Effect.flip(
          Effect.forEach(
            Array.from({ length: limits.requests }, (_, round) => round),
            cycle
          )
        );

        expect(refused.reason).toBe("capacity");

        const other: MemoryAgent = {
          kind: "agent",
          context: { ...agent.context, workspaceId: WorkspaceId.make("ws_other") },
        };

        expect(applied(yield* store.create(other, second, guard)).title).toBe(second.title);
      })
    );

    return Effect.runPromise(Effect.provide(program, sharedMemoryLayer(root, limits)));
  }));
