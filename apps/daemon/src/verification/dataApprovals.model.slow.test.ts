/** Independent target-policy model drives the real Session decider and SQLite approval projection. */
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  AgentSession,
  SessionId,
  Turn,
  TurnId,
  ApprovalDecision,
  Actor,
  ApprovalRequest,
  DataSource,
  DomainEvent,
  EventEnvelope,
  PersonId,
  RequestId,
  Sequence,
  ShareId,
} from "@polaris/protocol";
import { Schema } from "effect";
import fc from "fast-check";
import { decideSession } from "../engine/session.ts";
import { started } from "../data/approvals.testing.ts";
import {
  ApprovalStore,
  serverKey,
  TEAMMATE_ANSWERED,
  targetKey,
  targetOf,
} from "../data/approvalStore.ts";
import { workingTurn } from "../store/model.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const source = (index: number, local = false) =>
  new DataSource({
    id: `source-${index}`,
    name: `source-${index}`,
    engine: "postgres",
    host: index === 2 ? "server2" : "server1",
    port: 5432,
    database: index === 1 ? "db2" : "db1",
    user: index === 3 ? "admin" : "reader",
    locality: local ? "local" : "remote",
    foundIn: { kind: "manual" },
    access: "needs-approval",
    writes: "off",
    label: { text: "", colour: "none" },
    reachable: true,
  });

const at = started.session.createdAt;

const RUNS = pbtRuns(100);

test(
  "approval target, server, denial and revocation sequences agree with an independent model",
  () => {
    pbtAssert(
      import.meta.path,
      fc.property(
        fc.array(
          fc.record({
            target: fc.integer({ min: 0, max: 3 }),
            session: fc.integer({ min: 0, max: 1 }),
            action: fc.constantFrom(
              "allow",
              "server",
              "once",
              "deny",
              "teammate",
              "teammate-deny",
              "revoke",
              "earlier-revoke",
              "rebuild",
              "restart",
              "local",
              "remote",
              "writes",
              "writes-ask",
              "end"
            ),
          }),
          { minLength: 1, maxLength: 50 }
        ),
        (steps) => {
          const db = new Database(":memory:");
          let repository = new ApprovalStore(db);

          const records = [
            started,
            {
              ...started,
              session: new AgentSession({
                ...Schema.decodeUnknownSync(Schema.Struct(AgentSession.fields))(started.session),
                id: SessionId.make("model-session-2"),
              }),
              turns: [
                new Turn({
                  ...Schema.decodeUnknownSync(Schema.Struct(Turn.fields))(started.turns[0]!),
                  id: TurnId.make("model-turn-2"),
                  sessionId: SessionId.make("model-session-2"),
                }),
              ],
            },
          ];

          let sequence = 0;
          const log: Array<EventEnvelope> = [];
          const exact = new Map<number, Decided>();
          const local = new Set<number>();
          const writes = new Map<number, { local: boolean; policy: "ask" | "off" }>();
          const servers = new Map<string, number>();

          const apply = (events: ReadonlyArray<DomainEvent>) => {
            const envelopes = events.map(
              (event) =>
                new EventEnvelope({
                  event,
                  sequence: Sequence.make(++sequence),
                  occurredAt: at,
                  commandId: null,
                })
            );

            log.push(...envelopes);
            repository.apply(envelopes, sequence);

            return envelopes.find(({ event }) => DomainEvent.isAnyOf(["ApprovalResolved"])(event))
              ?.sequence;
          };

          try {
            for (const step of steps) {
              const target = source(step.target, local.has(step.target));
              const key = `${target.host}/${target.user}`;

              const handled = applyPolicy(
                step.action,
                step.target,
                target,
                key,
                repository,
                exact,
                servers,
                local,
                writes,
                apply
              );

              if (step.action === "restart") repository = new ApprovalStore(db);
              else if (step.action === "earlier-revoke") {
                revokeAsBefore(db, target);
                exact.delete(step.target);
                servers.delete(key);
                writes.delete(step.target);
              } else if (step.action === "rebuild") {
                apply(repository.unloggedRevokes(log, Sequence.make(sequence)));
                checkRebuilt(log, sequence, exact, servers, local);
              } else if (!handled) {
                const decided = decideApproval(
                  records[step.session]!,
                  sequence,
                  target,
                  step.action,
                  apply,
                  repository
                );

                records[step.session] = decided.record;
                updateModelDecision(
                  step.action,
                  step.target,
                  key,
                  decided.resolvedAt,
                  exact,
                  servers
                );
              }

              checkPolicy(repository, exact, servers, local, writes);
            }
          } finally {
            db.close();
          }
        }
      ),
      { numRuns: RUNS, ...pbtSeed() }
    );
  },
  pbtTimeout(RUNS, 100)
);

/** The owner's decision for one target, and the event that recorded it. */
interface Decided {
  readonly access: "approved" | "denied";
  readonly sequence: number;
}

/** A revoke as Daemons before `DataAccessRevoked` made it: in data.sqlite, not in the log. */
function revokeAsBefore(db: Database, source: DataSource) {
  const target = targetOf(source);

  db.query("DELETE FROM data_approval_rules WHERE key IN (?,?)").run(
    targetKey(target),
    serverKey(target)
  );
}

/** data.sqlite lost: a store folded from the log alone gives every target the same access. */
function checkRebuilt(
  log: ReadonlyArray<EventEnvelope>,
  sequence: number,
  exact: ReadonlyMap<number, Decided>,
  servers: ReadonlyMap<string, number>,
  local: ReadonlySet<number>
) {
  const db = new Database(":memory:");

  try {
    const rebuilt = new ApprovalStore(db);
    rebuilt.apply(log, sequence);

    for (let target = 0; target < 4; target++) {
      const { writes: _setting, ...access } = rebuilt.read(source(target, local.has(target)));
      expect(access).toEqual(expectedAccess(target, exact, servers, local));
    }
  } finally {
    db.close();
  }
}

const JOINED = "joined";

const teammate = Actor.cases.Teammate.make({
  shareId: ShareId.make("share"),
  personId: PersonId.make("person"),
  name: "Rowan",
});

function decideApproval(
  record: typeof started,
  sequence: number,
  target: DataSource,
  action: string,
  apply: (events: ReadonlyArray<DomainEvent>) => number | undefined,
  repository: ApprovalStore
) {
  const id = RequestId.make(`data-source-${sequence}`);
  const turn = workingTurn(record)!;

  const request = new ApprovalRequest({
    id,
    sessionId: record.session.id,
    turnId: turn.id,
    kind: "tool",
    dataSource: targetOf(target),
    title: "Read",
    detail: null,
    options: [],
    questions: [],
    openedAt: at,
  });

  const opened = decideSession(record, { type: "data.approvalRequested", request });
  apply(opened.events);
  record = opened.next.context.record!;

  const duplicate = decideSession(record, {
    type: "data.approvalRequested",
    request: new ApprovalRequest({
      ...Schema.decodeUnknownSync(Schema.Struct(ApprovalRequest.fields))(request),
      id: RequestId.make(`${id}-duplicate`),
    }),
  });

  expect(duplicate.events).toHaveLength(0);
  expect(record.session.state).toBe("needs-you");

  repository.join(id, record.session.id, turn.id);
  // Another Agent Session waits on the same card.
  repository.join(id, JOINED, JOINED);

  if (action === "end") {
    const ended = decideSession(record, {
      type: "harness.turnEnded",
      turnId: turn.id,
      status: "completed",
      error: null,
      checkpoint: null,
      at,
    });

    apply(ended.events);
    expect(repository.outcome(id, record.session.id)?.status).toBe("denied");
    expect(ended.next.context.record!.pending.size).toBe(0);

    const next = new Turn({
      ...Schema.decodeUnknownSync(Schema.Struct(Turn.fields))(turn),
      id: TurnId.make(`model-turn-${sequence}`),
      index: record.turns.length + 1,
    });

    const continued = decideSession(ended.next.context.record!, { type: "turn.send", turn: next });
    apply(continued.events);
    expect(workingTurn(continued.next.context.record!)?.id).toBe(next.id);

    return { record: continued.next.context.record!, resolvedAt: undefined };
  }

  const decision =
    action === "deny" || action === "teammate-deny"
      ? ApprovalDecision.cases.Deny.make({ reason: "No" })
      : ApprovalDecision.cases.Allow.make({
          remember: action !== "once" && action !== "teammate",
          dataScope: action === "server" ? "server" : "target",
        });

  const closed = decideSession(record, {
    type: "approval.respond",
    requestId: id,
    decision,
    resolvedBy: "test",
  });

  const byTeammate = action === "teammate" || action === "teammate-deny";

  const resolvedAt = apply(
    byTeammate
      ? closed.events.map((event) =>
          DomainEvent.matchOrElse(
            event,
            {
              ApprovalResolved: (resolved) =>
                DomainEvent.cases.ApprovalResolved.make({ ...resolved, actor: teammate }),
            },
            () => event
          )
        )
      : closed.events
  );

  record = closed.next.context.record!;
  expect(record.session.state).toBe("working");
  expect(record.pending.size).toBe(0);

  if (action === "once" || action === "teammate") {
    expect(repository.consume(id, record.session.id, turn.id, target)).toBe(true);
    expect(repository.consume(id, record.session.id, turn.id, target)).toBe(false);
    expect(repository.consume(id, JOINED, JOINED, target)).toBe(action === "once");
  }

  if (byTeammate)
    expect(repository.outcome(id, JOINED)).toEqual({
      status: "expired",
      reason: TEAMMATE_ANSWERED,
    });

  return { record, resolvedAt };
}

function expectedAccess(
  target: number,
  exact: ReadonlyMap<number, Decided>,
  servers: ReadonlyMap<string, number>,
  local: ReadonlySet<number>
) {
  const own = exact.get(target);

  if (own?.access === "denied") return { access: "denied" as const };

  const approvedSequence =
    own?.sequence ?? servers.get(`${source(target).host}/${source(target).user}`);

  if (approvedSequence !== undefined) return { access: "approved" as const, approvedSequence };

  return { access: local.has(target) ? ("read" as const) : ("needs-approval" as const) };
}

function checkPolicy(
  repository: ApprovalStore,
  exact: ReadonlyMap<number, Decided>,
  servers: ReadonlyMap<string, number>,
  local: Set<number>,
  writes: Map<number, { local: boolean; policy: "ask" | "off" }>
) {
  for (let target = 0; target < 4; target++) {
    expect(repository.read(source(target, local.has(target)))).toEqual({
      ...expectedAccess(target, exact, servers, local),
      writes:
        writes.get(target)?.local === local.has(target)
          ? writes.get(target)!.policy
          : local.has(target)
            ? "ask"
            : "off",
    });
  }
}

function updateModelDecision(
  action: string,
  target: number,
  key: string,
  resolvedAt: number | undefined,
  exact: Map<number, Decided>,
  servers: Map<string, number>
) {
  if (resolvedAt === undefined) return;

  if (action === "server") servers.set(key, resolvedAt);
  else if (action === "allow" || action === "deny") {
    exact.set(target, { access: action === "deny" ? "denied" : "approved", sequence: resolvedAt });
  }
}

function applyPolicy(
  action: string,
  index: number,
  target: DataSource,
  key: string,
  repository: ApprovalStore,
  exact: Map<number, Decided>,
  servers: Map<string, number>,
  local: Set<number>,
  writes: Map<number, { local: boolean; policy: "ask" | "off" }>,
  apply: (events: ReadonlyArray<DomainEvent>) => number | undefined
) {
  switch (action) {
    case "revoke":
      apply([DomainEvent.cases.DataAccessRevoked.make({ target: targetOf(target) })]);
      exact.delete(index);
      servers.delete(key);
      writes.delete(index);

      return true;
    case "local":
      local.add(index);

      return true;
    case "remote":
      local.delete(index);

      return true;
    case "writes":
    case "writes-ask":
      repository.setWrites(target, action === "writes" ? "off" : "ask");
      writes.set(index, { local: local.has(index), policy: action === "writes" ? "off" : "ask" });

      return true;
    default:
      return false;
  }
}
