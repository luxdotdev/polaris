import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { ApprovalDecision, DataSource } from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { DataApprovalRequired } from "./approvalRequired.ts";
import { ApprovalStore } from "./approvalStore.ts";
import { DataApprovals } from "./approvals.ts";
import { approvalLayer, seedDataSession, started } from "./approvals.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { decideSession } from "../engine/session.ts";

const branchless = new DataSource({
  id: "app",
  name: "app",
  engine: "postgres",
  host: "/tmp/pg-socket",
  port: 5432,
  database: "app",
  user: "reader",
  locality: "remote",
  foundIn: { kind: "manual" },
  access: "needs-approval",
  writes: "off",
  label: { text: "", colour: "none" },
});

const on = (name: string) =>
  new DataSource({
    ...Schema.encodeSync(DataSource)(branchless),
    branch: { provider: "neon", name },
  });

const staging = on("ep-staging");

const production = on("ep-production");

const run = <A, E>(
  program: Effect.Effect<A, E, DataApprovals | EventStore | import("effect").Scope.Scope>
) => Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(approvalLayer())));

const ask = (source: DataSource) =>
  Effect.gen(function* () {
    const approvals = yield* DataApprovals;
    const result = yield* Effect.flip(approvals.require(started.session.id, source));

    if (!Predicate.isTagged(result, "DataApprovalRequired")) throw new Error(result.message);

    return result.approvalId;
  });

const approve = (
  id: import("@polaris/protocol").RequestId,
  remember: boolean,
  dataScope: "target" | "server" = "target"
) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* store.commit({
      commandId: null,
      decide: (model) =>
        Effect.succeed(
          decideSession(model.sessions.get(started.session.id), {
            type: "approval.respond",
            requestId: id,
            decision: ApprovalDecision.cases.Allow.make({ remember, dataScope }),
            resolvedBy: "test",
          }).events
        ),
    });
  });

test.each([
  ["one branch does not cover another", staging, production],
  ["a branch does not cover the database without one", staging, branchless],
  ["the database without a branch does not cover a branch", branchless, production],
] as const)("a remembered target approval: %s (V-390)", (_case, granted, asked) =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      yield* approve(yield* ask(granted), true);
      expect((yield* approvals.read(granted)).access).toBe("approved");
      expect((yield* approvals.read(asked)).access).toBe("needs-approval");
      expect(yield* Effect.flip(approvals.require(started.session.id, asked))).toBeInstanceOf(
        DataApprovalRequired
      );
    })
  )
);

test("a server approval still covers every branch, as its card says", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      yield* approve(yield* ask(staging), true, "server");
      expect((yield* approvals.read(production)).access).toBe("approved");
    })
  ));

test("writes allowed on one branch stay off on another", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      yield* approvals.change(staging, "ask");
      expect((yield* approvals.read(staging)).writes).toBe("ask");
      expect((yield* approvals.read(production)).writes).toBe("off");
    })
  ));

test("a pending request on one branch is not shared, nor its one-request grant used, by another", () =>
  run(
    Effect.gen(function* () {
      yield* seedDataSession;
      const approvals = yield* DataApprovals;
      const first = yield* ask(staging);
      const second = yield* Effect.flip(approvals.require(started.session.id, production));
      expect(second).not.toMatchObject({ approvalId: first });
      yield* approve(first, false);
      const turn = started.turns[0]!.id;
      yield* approvals.require(started.session.id, staging, turn, first);
      expect(
        yield* Effect.flip(approvals.require(started.session.id, production, turn, first))
      ).toBeInstanceOf(DataApprovalRequired);
    })
  ));

const legacyKey = (source: DataSource) =>
  JSON.stringify([source.engine, source.host, source.port, source.database, source.user]);

const upgraded = (rows: ReadonlyArray<readonly [key: string, access: string, writes: string]>) => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE data_approval_rules (key TEXT PRIMARY KEY, access TEXT NOT NULL, writes TEXT NOT NULL DEFAULT 'off',
    origin TEXT NOT NULL DEFAULT 'decision', write_locality TEXT)`);

  for (const [key, access, writes] of rows)
    db.query(
      "INSERT INTO data_approval_rules(key,access,writes,origin,write_locality) VALUES (?,?,?,?,?)"
    ).run(key, access, writes, access === "needs-approval" ? "default" : "decision", "remote");

  return new ApprovalStore(db);
};

test("an old branchless target approval asks again after upgrade, on every source it named", () => {
  const store = upgraded([[legacyKey(staging), "approved", "ask"]]);
  expect(store.read(staging)).toEqual({ access: "needs-approval", writes: "off" });
  expect(store.read(production)).toEqual({ access: "needs-approval", writes: "off" });
  expect(store.read(branchless)).toEqual({ access: "needs-approval", writes: "off" });
});

test("an old deny keeps denying the source without a branch after upgrade", () => {
  const store = upgraded([[legacyKey(branchless), "denied", "off"]]);
  expect(store.read(branchless).access).toBe("denied");
  expect(store.read(staging).access).toBe("needs-approval");
});

test("an old server approval is kept: its scope never named a branch", () => {
  const server = JSON.stringify([branchless.engine, branchless.host, branchless.port, "reader"]);
  const store = upgraded([[server, "approved", "off"]]);
  expect(store.read(production).access).toBe("approved");
});
