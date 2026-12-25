import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ForgetLessonInput,
  type ReviseLessonInput,
  type Lesson,
  LessonAuthor,
  LessonId,
  LessonRevision,
  LessonScope,
  RequestId,
  SessionId,
  SharedMemoryError,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, ManagedRuntime, Result } from "effect";
import { TestClock } from "effect/testing";
import {
  type CreateLessonInput,
  type LessonMutation,
  type MemoryActor,
  type MemoryApprovalChange,
  type MemoryAgent,
  type MemoryWriteGuard,
  SharedMemory,
} from "../service.ts";
import { lessonStoreDirectory, lessonStorePath } from "./database.ts";
import { rememberGuard } from "./guards.ts";
import { sharedMemoryLayer } from "./index.ts";

const session = (key: string, workspace: string, turn = "first"): MemoryAgent => {
  const sessionId = SessionId.make(key);

  return {
    kind: "agent",
    context: {
      sessionId,
      workspaceId: WorkspaceId.make(workspace),
      sourceTurn: { sessionId, turnId: TurnId.make(turn) },
    },
  };
};

const billing = session("billing-agent", "billing");

const release = session("release-agent", "release");

const user = { kind: "user" } as const;

const hostReader = { ...user, view: { workspaceId: null } };

const billingReader = { ...user, view: { workspaceId: billing.context.workspaceId } };

const applied = <A>(result: LessonMutation<A>): A => {
  if (result.kind !== "applied") throw new Error(`Expected applied, got ${result.kind}`);

  return result.value;
};

const approvedChange = <A>(result: LessonMutation<A>) => {
  if (result.kind !== "approval-required") throw new Error(`Expected Approval, got ${result.kind}`);

  return result.change;
};

const ref = ({ id, revision }: { id: LessonId; revision: LessonRevision }) => ({
  id,
  expectedRevision: revision,
});

const testGuard: MemoryWriteGuard = (write) => write(() => {});

const trusted = (store: SharedMemory["Service"]) => ({
  ...store,
  create: (actor: MemoryAgent, input: CreateLessonInput) => store.create(actor, input, testGuard),
  revise: (actor: MemoryActor, input: ReviseLessonInput) => store.revise(actor, input, testGuard),
  forget: (actor: MemoryActor, input: ForgetLessonInput) => store.forget(actor, input, testGuard),
  applyApproved: (...args: [MemoryAgent, Parameters<typeof store.applyApproved>[1], RequestId]) =>
    store.applyApproved(...args, testGuard),
});

const run = <A, E>(root: string, effect: Effect.Effect<A, E, SharedMemory>) =>
  Effect.runPromise(Effect.provide(effect, sharedMemoryLayer(root)));

const fixture = async (use: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), "polaris-lessons-"));

  try {
    await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const title = "Release steps";

const lesson = { title, body: "Use a dedicated serializer and the checksum instrument." };

test("opens no database for an unused Layer or empty recall and reopens durable private FTS5", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(existsSync(lessonStoreDirectory(root))).toBe(false);
        expect(yield* store.search(billing, { query: "checksum" })).toEqual({
          lessons: [],
          truncated: false,
        });
        expect(yield* store.brief(billing)).toEqual({ markdown: "" });
        expect(existsSync(lessonStoreDirectory(root))).toBe(false);
      })
    );

    const saved = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        return applied(yield* store.create(billing, lesson));
      })
    );

    const path = lessonStorePath(root);

    if (process.platform !== "win32") {
      expect(statSync(lessonStoreDirectory(root)).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(yield* store.read(billing, { id: saved.id })).toEqual(saved);
        const result = yield* store.search(billing, { query: '"checksum": SERIALIZER! *' });
        expect(result.lessons.map((row) => row.id)).toEqual([saved.id]);
        expect(result.lessons[0]).not.toHaveProperty("body");
        expect((yield* store.search(billing, { query: "*()!" })).lessons).toEqual([]);
        expect((yield* store.search(billing, { query: "serial" })).lessons).toEqual([]);
      })
    );
  }));

test("filters before applying limits and never opens or mutates another Workspace's lesson by ID", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        const local = applied(
          yield* store.create(billing, { ...lesson, title: "Billing checklist" })
        );

        yield* TestClock.adjust("1 millis");
        const requestId = RequestId.make("host-create");

        const host = yield* store.applyApproved(
          billing,
          approvedChange(yield* store.create(billing, { ...lesson, scope: "host", requestId })),
          requestId
        );

        yield* TestClock.adjust("1 millis");
        const foreign = applied(yield* store.create(release, { ...lesson, title: "Release only" }));
        const expected = [host.id, local.id];
        expect(
          (yield* store.search(billing, { query: "checksum", limit: 2 })).lessons.map(
            (row) => row.id
          )
        ).toEqual(expected);
        expect(
          (yield* store.search(billingReader, { query: "checksum" })).lessons.map((row) => row.id)
        ).toEqual(expected);
        expect((yield* store.search(billing, {})).lessons.map((row) => row.id)).toEqual(expected);
        const hostHits = yield* store.search(hostReader, { query: "checksum", limit: 1 });
        expect(hostHits.lessons.map((row) => row.id)).toEqual([host.id]);
        expect(hostHits.truncated).toBe(false);

        for (const reader of [billing, billingReader, hostReader]) {
          expect((yield* Effect.flip(store.read(reader, { id: foreign.id }))).reason).toBe(
            "not-found"
          );
        }

        expect(
          (yield* Effect.flip(store.revise(billing, { ...ref(foreign), ...lesson }))).reason
        ).toBe("not-found");
        expect((yield* Effect.flip(store.forget(billing, ref(foreign)))).reason).toBe("not-found");
        const brief = yield* store.brief(billing);
        expect(brief).toEqual(yield* store.brief(billingReader));
        expect(brief.markdown).toInclude("Billing checklist");
        expect(brief.markdown).not.toInclude("Release only");
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }));

test("bounds listing and FTS, and shares one preview with complete lessons under the brief cap", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const body = "firmware ".repeat(210).trim();

        for (let i = 0; i < 22; i += 1) {
          yield* TestClock.adjust("1 millis");
          yield* store.create(billing, { title: `Release note ${i}`, body: `${body} finish${i}` });
        }

        const recent = yield* store.search(billing, {});
        expect(recent.lessons).toHaveLength(10);
        expect(recent.truncated).toBe(true);
        const matched = yield* store.search(billing, { query: "firmware", limit: 20 });
        expect(matched.lessons).toHaveLength(20);
        expect(matched.truncated).toBe(true);
        const brief = yield* store.brief(billing);
        expect(brief).toEqual(yield* store.brief(billingReader));
        expect(brief.markdown.length).toBeLessThanOrEqual(4_000);
        expect(brief.markdown).toInclude(`## Release note 21\n\n${body} finish21`);
        expect(brief.markdown).not.toInclude("Release note 0\n");
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }));

test("V-56: newer agent lessons never push the user's own out of the brief", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const mine = applied(yield* store.create(billing, lesson));
        yield* TestClock.adjust("1 millis");
        yield* store.revise(user, { ...ref(mine), title, body: "The owner's correction." });

        // More than the brief reads, each long enough that two fill it.
        for (let i = 0; i < 21; i += 1) {
          yield* TestClock.adjust("1 millis");
          yield* store.create(billing, { title: `Agent note ${i}`, body: `${i} `.repeat(600) });
        }

        const { markdown } = yield* store.brief(billing);
        expect(markdown).toStartWith(`# MEMORY.md\n\n## ${title}\n\nThe owner's correction.`);
        expect(markdown).toInclude("## Agent note 20");
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }));

test("two store handles cannot apply competing mutations to the same reviewed revision", () =>
  fixture(async (root) => {
    const first = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        return applied(yield* store.create(billing, lesson));
      })
    );

    const left = ManagedRuntime.make(sharedMemoryLayer(root));
    const right = ManagedRuntime.make(sharedMemoryLayer(root));
    const read = SharedMemory.use((store) => store.read(billing, { id: first.id }));

    const compete = (review: typeof first, body: string) =>
      SharedMemory.use((store) =>
        Effect.result(store.revise(billing, { ...ref(review), title, body }, testGuard))
      );

    try {
      const [firstReview, secondReview] = await Promise.all([
        left.runPromise(read),
        right.runPromise(read),
      ]);

      const outcomes = await Promise.all([
        left.runPromise(compete(firstReview, "first decision")),
        right.runPromise(compete(secondReview, "second decision")),
      ]);

      const current = await right.runPromise(read);
      expect(outcomes.filter(Result.isSuccess).map((result) => applied(result.success))).toEqual([
        current,
      ]);
      expect(outcomes.filter(Result.isFailure).map((result) => result.failure.reason)).toEqual([
        "conflict",
      ]);
      expect(current.revision).toBe(LessonRevision.make(2));
    } finally {
      await Promise.all([left.dispose(), right.dispose()]);
    }
  }));

test("user correction survives stale and autonomous replacements, including new IDs and old keys", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const saved = applied(yield* store.create(billing, lesson));

        const correction = applied(
          yield* store.revise(user, {
            ...ref(saved),
            title: "Serialization convention",
            body: "Use the shared codec.",
          })
        );

        expect(
          (yield* Effect.flip(store.revise(billing, { ...ref(saved), ...lesson }))).reason
        ).toBe("conflict");

        const staleId = RequestId.make("stale-revision");

        const approval = approvedChange(
          yield* store.revise(billing, {
            ...ref(correction),
            title,
            body: "Apply earlier guidance.",
            requestId: staleId,
          })
        );

        const forgetId = RequestId.make("pending-forget");
        const forgetting = session("billing-agent", "billing", "forget-turn");
        expect(
          approvedChange(
            yield* store.forget(forgetting, { ...ref(correction), requestId: forgetId })
          ).kind
        ).toBe("forget");
        expect(yield* store.read(billing, { id: saved.id })).toEqual(correction);

        for (const input of [
          { title: "  RELEASE-STEPS  ", body: "Some rewritten body." },
          { title: "Unrelated title", body: ` ${lesson.body.toUpperCase()}  ` },
          { title: "Serialization convention", body: "Reinstate the old behavior." },
        ]) {
          expect((yield* Effect.flip(store.create(billing, input))).reason).toBe("protected");
        }

        const ordinary = applied(
          yield* store.create(billing, { title: "Another topic", body: "Independent content" })
        );

        expect(
          (yield* Effect.flip(store.revise(billing, { ...ref(ordinary), ...lesson }))).reason
        ).toBe("protected");
        expect(applied(yield* store.create(release, lesson)).body).toBe(lesson.body);

        const newer = applied(
          yield* store.revise(user, {
            ...ref(correction),
            title: correction.title,
            body: "Use the validated shared codec.",
          })
        );

        expect((yield* Effect.flip(store.applyApproved(billing, approval, staleId))).reason).toBe(
          "conflict"
        );
        expect(yield* store.read(billing, { id: saved.id })).toEqual(newer);

        const approvedId = RequestId.make("fresh-revision");
        const editing = session("billing-agent", "billing", "edit-turn");

        const approved = approvedChange(
          yield* store.revise(editing, {
            ...ref(newer),
            title: newer.title,
            body: "Use the approved shared codec.",
            requestId: approvedId,
          })
        );

        yield* store.applyApproved(editing, approved, approvedId);
        const final = yield* store.read(billing, { id: newer.id });
        expect(final).toMatchObject({
          protection: "user-protected",
          body: "Use the approved shared codec.",
          sourceTurn: saved.sourceTurn,
        });
        expect((yield* store.search(billing, { query: "checksum" })).lessons).toEqual([]);
      })
    );
  }));

test("forget removes active fields and terms, with durable minimum guards and no ID reuse", () =>
  fixture(async (root) => {
    const saved = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const created = applied(yield* store.create(billing, lesson));

        const renamed = applied(
          yield* store.revise(user, {
            ...ref(created),
            title: "Invoice checklist",
            body: "Run the new smoke first.",
          })
        );

        expect(applied(yield* store.forget(user, ref(renamed)))).toEqual({
          id: created.id,
          revision: LessonRevision.make(3),
        });

        return renamed;
      })
    );

    const db = new Database(lessonStorePath(root), { readonly: true });

    try {
      expect(db.query("SELECT title, body FROM lessons").all()).toEqual([]);
      expect(db.query("SELECT title, body FROM lesson_fts").all()).toEqual([]);
    } finally {
      db.close();
    }

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect((yield* Effect.flip(store.read(billing, { id: saved.id }))).reason).toBe(
          "not-found"
        );
        expect((yield* store.search(billing, { query: "checksum" })).lessons).toEqual([]);
        expect(yield* store.brief(billing)).toEqual({ markdown: "" });
        expect((yield* Effect.flip(store.create(billing, lesson))).reason).toBe("protected");
        expect(
          (yield* Effect.flip(store.create(billing, { title: saved.title, body: saved.body })))
            .reason
        ).toBe("protected");

        const fresh = applied(
          yield* store.create(billing, { title: "New preference", body: "Keep the new format." })
        );

        expect(fresh.id).not.toBe(saved.id);
      })
    );
  }));

test("Host create requires an exact one-off draft and retains the original Agent Session and Turn", () =>
  fixture(async (root) => {
    const requestId = RequestId.make("host-draft");
    const nextTurn = session("billing-agent", "billing", "later");

    const completed = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const input = { ...lesson, scope: "host" as const, requestId };
        const draft = approvedChange(yield* store.create(billing, input));

        if (draft.kind !== "create") throw new Error("Expected Host create");

        expect(yield* store.brief(hostReader)).toEqual({ markdown: "" });
        expect((yield* Effect.flip(store.create(billing, input))).reason).toBe("conflict");
        expect((yield* Effect.flip(store.applyApproved(release, draft, requestId))).reason).toBe(
          "conflict"
        );
        expect((yield* Effect.flip(store.applyApproved(nextTurn, draft, requestId))).reason).toBe(
          "conflict"
        );
        const changed = { ...draft, after: { ...draft.after, body: "Different content." } };
        expect((yield* Effect.flip(store.applyApproved(billing, changed, requestId))).reason).toBe(
          "conflict"
        );
        expect(
          (yield* Effect.flip(store.applyApproved(billing, draft, RequestId.make("unreserved"))))
            .reason
        ).toBe("conflict");
        const result = yield* store.applyApproved(billing, draft, requestId);
        expect(yield* store.read(release, { id: result.id })).toMatchObject({
          ...lesson,
          scope: LessonScope.cases.Host.make({}),
          sourceTurn: billing.context.sourceTurn,
          updatedBy: LessonAuthor.cases.Agent.make({ sessionId: billing.context.sessionId }),
        });
        expect((yield* store.search(hostReader, {})).lessons.map((hit) => hit.id)).toEqual([
          result.id,
        ]);

        const corrected = applied(
          yield* store.revise(user, { ...ref(result), title, body: "Use the owner checklist." })
        );

        expect(corrected).toMatchObject({
          body: "Use the owner checklist.",
          protection: "user-protected",
          scope: LessonScope.cases.Host.make({}),
        });
        expect(applied(yield* store.forget(user, ref(corrected))).id).toBe(result.id);

        return { draft, receipt: refReceipt(result) };
      })
    );

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(yield* store.applyApproved(nextTurn, completed.draft, requestId)).toEqual(
          completed.receipt
        );
        expect(yield* store.create(nextTurn, { ...lesson, scope: "host", requestId })).toEqual({
          kind: "replayed",
          value: completed.receipt,
        });
        expect((yield* Effect.flip(store.create(release, lesson))).reason).toBe("protected");
      })
    );
  }));

const refReceipt = ({ id, revision }: { id: LessonId; revision: LessonRevision }) => ({
  id,
  revision,
});

test("request IDs are operation- and caller-bound; durable retries never return superseded lesson text", () =>
  fixture(async (root) => {
    const requestId = RequestId.make("retry");
    const legacy = { title: "Earlier checklist", body: "Record the staging version." };
    const replacement = { title: "New checklist", body: "Follow the revised process." };

    const first = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        return applied(yield* store.create(billing, { ...lesson, requestId }));
      })
    );

    const db = new Database(lessonStorePath(root));

    try {
      // Seed dormant guard history from an earlier store version.
      rememberGuard(db, billing.context.workspaceId, first.id, legacy);
    } finally {
      db.close();
    }

    const saved = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const other = applied(yield* store.create(release, { ...lesson, requestId }));
        expect(other.id).not.toBe(first.id);
        expect(
          (yield* Effect.flip(store.create(billing, { ...lesson, body: "Different.", requestId })))
            .reason
        ).toBe("conflict");

        const revised = applied(
          yield* store.revise(billing, {
            ...ref(first),
            ...replacement,
            requestId,
          })
        );

        const forgotten = applied(yield* store.forget(billing, { ...ref(revised), requestId }));

        return { first, revised, forgotten };
      })
    );

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(yield* store.create(billing, { ...lesson, requestId })).toEqual({
          kind: "replayed",
          value: refReceipt(saved.first),
        });
        expect(
          yield* store.revise(billing, {
            ...ref(saved.first),
            ...replacement,
            requestId,
          })
        ).toEqual({ kind: "replayed", value: refReceipt(saved.revised) });
        expect(yield* store.forget(billing, { ...ref(saved.revised), requestId })).toEqual({
          kind: "replayed",
          value: saved.forgotten,
        });
        expect((yield* store.search(billing, {})).lessons).toEqual([]);

        const peer = session("billing-reviewer", "billing");
        expect((yield* Effect.flip(store.create(peer, legacy))).reason).toBe("protected");

        for (const content of [lesson, replacement]) {
          const fresh = applied(yield* store.create(peer, content));
          expect(fresh.id).not.toBe(first.id);
        }
      })
    );
  }));

test("rejects writes without a current source Turn from the authenticated Agent Session", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        const saved = applied(yield* store.create(billing, lesson));
        const noSource = { ...billing, context: { ...billing.context, sourceTurn: null } };

        const wrongSource = {
          ...billing,
          context: { ...billing.context, sourceTurn: release.context.sourceTurn },
        };

        expect((yield* Effect.flip(store.create(noSource, lesson))).reason).toBe("missing-source");
        expect(
          (yield* Effect.flip(store.revise(wrongSource, { ...ref(saved), ...lesson }))).reason
        ).toBe("missing-source");
        expect((yield* Effect.flip(store.forget(noSource, ref(saved)))).reason).toBe(
          "missing-source"
        );
        expect(yield* store.read(billing, { id: saved.id })).toEqual(saved);
      })
    );
  }));

test.skipIf(process.platform === "win32")(
  "refuses a redirected database file without changing the target",
  () =>
    fixture(async (root) => {
      const outside = join(root, "not-a-store");
      writeFileSync(outside, "not private memory", { mode: 0o644 });
      const originalMode = statSync(outside).mode;
      mkdirSync(lessonStoreDirectory(root), { mode: 0o700 });
      symlinkSync(outside, lessonStorePath(root));
      await run(
        root,
        Effect.gen(function* () {
          const store = trusted(yield* SharedMemory);
          expect((yield* Effect.flip(store.create(billing, lesson))).reason).toBe("storage");
          expect((yield* Effect.flip(store.search(billing, {}))).reason).toBe("storage");
        })
      );
      expect(await Bun.file(outside).text()).toBe("not private memory");
      expect(statSync(outside).mode).toBe(originalMode);
    })
);

const revokedOwner: MemoryWriteGuard = (write) =>
  write(() => {
    throw new SharedMemoryError({
      reason: "ineligible",
      message: "Test owner revoked",
      fix: "Check user access.",
    });
  });

const checkHostApproval = Effect.fnUntraced(function* (
  store: SharedMemory["Service"],
  actor: MemoryAgent,
  saved: Lesson,
  change: MemoryApprovalChange,
  requestId: RequestId
) {
  if (change.kind === "create") throw new Error("Expected a change to a saved Host lesson");
  expect(change.before).toEqual(saved);

  const changed = { ...change, before: { ...change.before, title: "Different saved title" } };
  const conflict = yield* Effect.flip(store.applyApproved(actor, changed, requestId, testGuard));
  expect(conflict.reason).toBe("conflict");

  const refused = yield* Effect.flip(store.applyApproved(actor, change, requestId, revokedOwner));
  expect(refused.reason).toBe("ineligible");
  expect(yield* store.read(actor, { id: saved.id })).toEqual(saved);
});

test.each([
  "Host create",
  "ordinary Host revise",
  "ordinary Host forget",
  "protected revise",
  "protected forget with an internal correlation ID",
] as const)("reopen retires an unresolved %s Approval", (operation) =>
  fixture(async (root) => {
    const requestId = RequestId.make(
      operation === "protected forget with an internal correlation ID"
        ? "mcp-internal-correlation"
        : "explicit-request"
    );

    const hostMutation =
      operation === "ordinary Host revise" || operation === "ordinary Host forget";

    const actor = hostMutation ? release : billing;

    const saved = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        if (hostMutation) {
          const seedId = RequestId.make("host-seed");

          const seed = approvedChange(
            yield* store.create(billing, { ...lesson, scope: "host", requestId: seedId })
          );

          const receipt = yield* store.applyApproved(billing, seed, seedId);
          const host = yield* store.read(release, { id: receipt.id });
          expect(host.protection).toBe("ordinary");

          return host;
        }

        const initial = applied(yield* store.create(billing, lesson));

        return applied(yield* store.revise(user, { ...ref(initial), ...lesson }));
      })
    );

    const request = (requestId: RequestId, caller = actor) =>
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        switch (operation) {
          case "Host create":
            return yield* store.create(caller, {
              title: "Host guidance",
              body: "Check shared outputs.",
              scope: "host",
              requestId,
            });
          case "ordinary Host revise":
          case "protected revise":
            return yield* store.revise(caller, {
              ...ref(saved),
              title,
              body: "Different guidance.",
              requestId,
            });
          case "ordinary Host forget":
          case "protected forget with an internal correlation ID":
            return yield* store.forget(caller, { ...ref(saved), requestId });
        }
      });

    const draft = approvedChange<unknown>(await run(root, request(requestId)));
    const freshId = RequestId.make("fresh-request");
    const freshTurn = session(actor.context.sessionId, actor.context.workspaceId, "next-turn");

    const completed = await run(
      root,
      Effect.gen(function* () {
        const rawStore = yield* SharedMemory;
        const store = trusted(rawStore);
        expect((yield* Effect.flip(request(requestId))).reason).toBe("conflict");
        expect((yield* Effect.flip(store.applyApproved(actor, draft, requestId))).reason).toBe(
          "conflict"
        );
        expect(yield* store.read(actor, { id: saved.id })).toEqual(saved);
        expect((yield* store.search(hostReader, {})).lessons.map(({ id }) => id)).toEqual(
          hostMutation ? [saved.id] : []
        );

        expect((yield* Effect.flip(request(freshId))).reason).toBe("conflict");
        const fresh = approvedChange<unknown>(yield* request(freshId, freshTurn));

        if (hostMutation) {
          yield* checkHostApproval(rawStore, freshTurn, saved, fresh, freshId);
        }

        const result = yield* store.applyApproved(freshTurn, fresh, freshId);

        if (operation === "ordinary Host revise") {
          expect(yield* store.read(billing, { id: saved.id })).toMatchObject({
            revision: 2,
            title,
            body: "Different guidance.",
            scope: saved.scope,
            sourceTurn: saved.sourceTurn,
          });
        }

        if (operation === "ordinary Host forget") {
          expect((yield* Effect.flip(store.read(billing, { id: saved.id }))).reason).toBe(
            "not-found"
          );
        }

        return { draft: fresh, receipt: refReceipt(result) };
      })
    );

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(yield* store.applyApproved(actor, completed.draft, freshId)).toEqual(
          completed.receipt
        );
        expect(yield* request(freshId)).toEqual({
          kind: "replayed",
          value: completed.receipt,
        });
      })
    );
  })
);

test("a protected mutation needs a correlation ID before opening an Approval", () =>
  fixture(async (root) => {
    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect(
          (yield* Effect.flip(store.create(billing, { ...lesson, scope: "host" }))).reason
        ).toBe("conflict");
        expect((yield* store.search(hostReader, {})).lessons).toEqual([]);
      })
    );
  }));

test.each([
  [
    "secure-delete disabled",
    "INSERT INTO lesson_fts(lesson_fts, rank) VALUES ('secure-delete', 0)",
  ],
  ["FTS5 table missing", "DROP TABLE lesson_fts"],
] as const)("reopen fails closed before recall or preview with %s", (_condition, alter) =>
  fixture(async (root) => {
    const saved = await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);

        return applied(yield* store.create(billing, lesson));
      })
    );

    const db = new Database(lessonStorePath(root));

    try {
      db.exec(alter);
    } finally {
      db.close();
    }

    await run(
      root,
      Effect.gen(function* () {
        const store = trusted(yield* SharedMemory);
        expect((yield* Effect.flip(store.read(billing, { id: saved.id }))).reason).toBe("storage");
        expect((yield* Effect.flip(store.search(billing, {}))).reason).toBe("storage");
        expect((yield* Effect.flip(store.brief(billing))).reason).toBe("storage");
      })
    );
  })
);
