/** Per-Host decisions projected from durable approval events into data.sqlite. */
import { Database } from "bun:sqlite";
import { WriteApprovalStore } from "./writeApprovalStore.ts";
import {
  DataSourceApproval,
  DomainEvent,
  type Sequence,
  type ApprovalRequest,
  type EventEnvelope,
  type DataSource,
} from "@polaris/protocol";
import { Match, Predicate, Schema } from "effect";
import { serverEngine } from "./engine.ts";
import { filePolicy } from "./sqlite/policy.ts";

export const targetOf = (source: DataSource) =>
  new DataSourceApproval({
    sourceId: source.id,
    sourceName: source.name,
    ...(source.branch === undefined ? undefined : { branch: source.branch }),
    engine: serverEngine(source.engine),
    host: source.host,
    port: source.port,
    database: source.database,
    user: source.user ?? "",
  });

/** The Query Log and snapshot key for any source; SQLite is keyed by its file. */
export const sourceKey = (source: DataSource) =>
  source.engine === "sqlite"
    ? JSON.stringify([source.engine, source.path ?? ""])
    : targetKey(targetOf(source));

/** Why a revoke closed the requests waiting on what it revoked. */
export const ACCESS_REVOKED = "Access revoked";

/** What a session that only joined the request hears when a Teammate answered it. */
export const TEAMMATE_ANSWERED = "A teammate answered this for the agent session shared with them.";

export type ReadOutcome =
  | { readonly status: "approved" | "pending" }
  | { readonly status: "denied"; readonly reason: string | null }
  | { readonly status: "expired"; readonly reason: string };

export const serverKey = (target: DataSourceApproval) =>
  JSON.stringify([target.engine, target.host, target.port, target.user]);

/** A target rule names its provider branch (V-390); null on a source without one. */
export const targetKey = (target: DataSourceApproval) =>
  JSON.stringify([
    target.engine,
    target.host,
    target.port,
    target.database,
    target.user,
    target.branch?.provider ?? null,
    target.branch?.name ?? null,
  ]);

/** Rules keyed before V-390 named no branch: each keeps only a deny, for the source without one. */
const upgradeBranchlessRules = (db: Database) => {
  const old = db
    .query<{ key: string; access: string; origin: string; locality: string | null }, []>(
      "SELECT key,access,origin,write_locality AS locality FROM data_approval_rules WHERE json_array_length(key)=5"
    )
    .all();

  if (old.length === 0) return;

  const insert = db.query(
    "INSERT OR IGNORE INTO data_approval_rules(key,access,writes,origin,write_locality) VALUES (?,?,'off',?,?)"
  );

  db.transaction(() => {
    for (const row of old) {
      // SAFETY: a five-element key was written by targetKey before V-390.
      const key = JSON.stringify([...(JSON.parse(row.key) as unknown[]), null, null]);
      const denied = row.access === "denied";
      insert.run(
        key,
        denied ? "denied" : "needs-approval",
        denied ? row.origin : "default",
        row.locality
      );
    }

    db.exec("DELETE FROM data_approval_rules WHERE json_array_length(key)=5");
  })();
};

interface SourcePolicy {
  access: DataSource["access"];
  writes: DataSource["writes"];
  approvedSequence?: number;
}

type RevokedEarlier = NonNullable<
  Extract<DomainEvent, { readonly _tag: "DataAccessRevoked" }>["earlier"]
>;

/** The replay cursor; `revokes_logged` is 0 until revokes older Daemons kept here are in the log. */
const openCursor = (db: Database) => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS data_approval_cursor (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, revokes_logged INTEGER NOT NULL DEFAULT 0)"
  );

  const columns = db.query<{ name: string }, []>("PRAGMA table_info(data_approval_cursor)").all();

  if (!columns.some((column) => column.name === "revokes_logged"))
    db.exec(
      "ALTER TABLE data_approval_cursor ADD COLUMN revokes_logged INTEGER NOT NULL DEFAULT 0"
    );
  // A new file folds the whole log, so it holds no revoke the log lacks.
  db.exec("INSERT OR IGNORE INTO data_approval_cursor(id,seq,revokes_logged) VALUES (1,0,1)");
};

const decodeTarget = Schema.decodeUnknownSync(Schema.fromJsonString(DataSourceApproval));

export class ApprovalStore {
  readonly writes: WriteApprovalStore;
  constructor(readonly db: Database) {
    this.writes = new WriteApprovalStore(db);
    openCursor(db);
    db.exec(`CREATE TABLE IF NOT EXISTS data_approval_requests (id TEXT PRIMARY KEY, session TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, reason TEXT);
      CREATE TABLE IF NOT EXISTS data_approval_waiters (request TEXT NOT NULL, session TEXT NOT NULL, turn TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(request,session,turn));
      CREATE TABLE IF NOT EXISTS data_approval_rules (key TEXT PRIMARY KEY, access TEXT NOT NULL, writes TEXT NOT NULL DEFAULT 'off');`);
    const columns = db.query<{ name: string }, []>("PRAGMA table_info(data_approval_rules)").all();

    if (!columns.some((column) => column.name === "origin")) {
      db.exec("ALTER TABLE data_approval_rules ADD COLUMN origin TEXT NOT NULL DEFAULT 'decision'");
      db.exec(
        "UPDATE data_approval_rules SET origin='default' WHERE access='read' OR access='needs-approval'"
      );
      db.exec("DELETE FROM data_approval_rules WHERE json_array_length(key)=3");
    }

    if (!columns.some((column) => column.name === "write_locality"))
      db.exec("ALTER TABLE data_approval_rules ADD COLUMN write_locality TEXT");

    if (!columns.some((column) => column.name === "decided_sequence"))
      db.exec("ALTER TABLE data_approval_rules ADD COLUMN decided_sequence INTEGER");
    upgradeBranchlessRules(db);

    const requests = db
      .query<{ name: string }, []>("PRAGMA table_info(data_approval_requests)")
      .all();

    if (!requests.some((column) => column.name === "own_session"))
      db.exec(
        "ALTER TABLE data_approval_requests ADD COLUMN own_session INTEGER NOT NULL DEFAULT 0"
      );
  }
  get cursor() {
    return this.db
      .query<{ seq: number }, []>("SELECT seq FROM data_approval_cursor WHERE id=1")
      .get()!.seq;
  }
  apply(events: ReadonlyArray<EventEnvelope>, cut: number) {
    this.db.transaction(() => {
      for (const envelope of events) {
        this.writes.apply(envelope);
        const { event, sequence } = envelope;
        Match.value(event).pipe(
          Match.tag("ApprovalRequested", ({ request }) => this.opened(request)),
          Match.tag("ApprovalResolved", ({ requestId, decision, actor }) => {
            const row = this.db
              .query<{ target: string }, [string]>(
                "SELECT target FROM data_approval_requests WHERE id=?"
              )
              .get(requestId);

            if (!row) return;
            const target = decodeTarget(row.target);
            // A Teammate answers for the session shared with them, never for the Host.
            const teammate = Predicate.isTagged(actor, "Teammate");

            if (teammate)
              this.db
                .query("UPDATE data_approval_requests SET own_session=1 WHERE id=?")
                .run(requestId);
            Match.value(decision).pipe(
              Match.tag("Allow", (choice) => {
                // A revoke denied it while it waited: the revoke stands, and no rule follows.
                const allowed = this.db
                  .query(
                    "UPDATE data_approval_requests SET status='approved' WHERE id=? AND status='pending'"
                  )
                  .run(requestId).changes;

                if (allowed === 1 && choice.remember && !teammate) {
                  this.set(
                    choice.dataScope === "server" ? serverKey(target) : targetKey(target),
                    "approved",
                    sequence
                  );
                }
              }),
              Match.tag("Deny", ({ reason }) => {
                this.db
                  .query("UPDATE data_approval_requests SET status='denied',reason=? WHERE id=?")
                  .run(reason, requestId);

                if (!teammate) this.set(targetKey(target), "denied", sequence);
              }),
              Match.orElse(() => {})
            );
          }),
          Match.tag("DataAccessRevoked", ({ target, earlier }) =>
            earlier === undefined ? this.revoked(target) : this.revokedEarlier(target, earlier)
          ),
          Match.tag("ApprovalWithdrawn", ({ requestId, reason }) => {
            this.db
              .query(
                "UPDATE data_approval_requests SET status='denied',reason=? WHERE id=? AND status='pending'"
              )
              .run(reason, requestId);
          }),
          Match.orElse(() => {})
        );
      }

      this.db.query("UPDATE data_approval_cursor SET seq=? WHERE id=1").run(cut);
    })();
  }
  private opened(request: ApprovalRequest) {
    if (!request.dataSource) return;
    this.db
      .query(
        "INSERT OR IGNORE INTO data_approval_requests(id,session,target,status) VALUES (?,?,?,'pending')"
      )
      .run(request.id, request.sessionId, JSON.stringify(request.dataSource));
  }
  private revoked(target: DataSourceApproval) {
    this.db
      .query("DELETE FROM data_approval_rules WHERE key IN (?,?)")
      .run(targetKey(target), serverKey(target));
    this.db
      .query(
        "UPDATE data_approval_requests SET status='denied',own_session=0,reason=? WHERE json_extract(target,'$.engine')=? AND json_extract(target,'$.host')=? AND json_extract(target,'$.port')=? AND json_extract(target,'$.user')=?"
      )
      .run(ACCESS_REVOKED, target.engine, target.host, target.port, target.user);
  }
  private revokedEarlier(target: DataSourceApproval, { rule, through }: RevokedEarlier) {
    this.db
      .query(
        "DELETE FROM data_approval_rules WHERE key=? AND origin='decision' AND decided_sequence<=?"
      )
      .run(rule === "server" ? serverKey(target) : targetKey(target), through);
  }
  get revokesLogged() {
    return (
      this.db
        .query<{ logged: number }, []>(
          "SELECT revokes_logged AS logged FROM data_approval_cursor WHERE id=1"
        )
        .get()!.logged === 1
    );
  }
  markRevokesLogged() {
    this.db.exec("UPDATE data_approval_cursor SET revokes_logged=1 WHERE id=1");
  }
  /** Rules the log (`events`, through `cut`) still folds to and this projection dropped (V-395). */
  unloggedRevokes(events: ReadonlyArray<EventEnvelope>, cut: Sequence) {
    const db = new Database(":memory:");

    try {
      new ApprovalStore(db).apply(events, cut);

      const decided = (from: Database) =>
        from
          .query<{ key: string }, []>("SELECT key FROM data_approval_rules WHERE origin='decision'")
          .all()
          .map(({ key }) => key);

      const held = new Set(decided(this.db));
      const dropped = new Set(decided(db).filter((key) => !held.has(key)));

      const targets = db
        .query<{ target: string }, []>("SELECT target FROM data_approval_requests")
        .all()
        .map((row) => decodeTarget(row.target));

      return targets.flatMap((target) =>
        (["target", "server"] as const).flatMap((rule) =>
          dropped.delete(rule === "server" ? serverKey(target) : targetKey(target))
            ? [
                DomainEvent.cases.DataAccessRevoked.make({
                  target,
                  earlier: { rule, through: cut },
                }),
              ]
            : []
        )
      );
    } finally {
      db.close();
    }
  }
  private set(key: string, access: string, sequence: Sequence) {
    this.db
      .query(
        "INSERT INTO data_approval_rules(key,access,origin,decided_sequence) VALUES (?,?,'decision',?) ON CONFLICT(key) DO UPDATE SET access=excluded.access,origin='decision',decided_sequence=excluded.decided_sequence"
      )
      .run(key, access, sequence);
  }
  read(source: DataSource): SourcePolicy {
    if (source.engine === "sqlite") return filePolicy(source);
    const target = targetOf(source);

    const query = this.db.query<
      {
        access: DataSource["access"];
        writes: DataSource["writes"];
        origin: string;
        write_locality: string | null;
        decided_sequence: number | null;
      },
      [string]
    >(
      "SELECT access,writes,origin,write_locality,decided_sequence FROM data_approval_rules WHERE key=?"
    );

    const exact = query.get(targetKey(target));
    const server = query.get(serverKey(target));
    const decision = exact?.origin === "decision" ? exact : server;
    const local = source.locality === "local";

    return {
      access: decision?.origin === "decision" ? decision.access : local ? "read" : "needs-approval",
      writes: exact?.write_locality === source.locality ? exact.writes : local ? "ask" : "off",
      ...(decision?.access === "approved" && decision.decided_sequence !== null
        ? { approvedSequence: decision.decided_sequence }
        : undefined),
    };
  }
  /** The writes policy is this Host's setting, kept here; access is folded from the event log. */
  setWrites(source: DataSource, writes: DataSource["writes"]) {
    this.db
      .query(
        "INSERT INTO data_approval_rules(key,access,writes,origin,write_locality) VALUES (?,'needs-approval',?,'default',?) ON CONFLICT(key) DO UPDATE SET writes=excluded.writes,write_locality=excluded.write_locality"
      )
      .run(targetKey(targetOf(source)), writes, source.locality);
  }
  join(id: string, session: string, turn: string) {
    this.db
      .query("INSERT OR IGNORE INTO data_approval_waiters(request,session,turn) VALUES (?,?,?)")
      .run(id, session, turn);
  }
  consume(id: string, session: string, turn: string, source: DataSource) {
    return (
      this.db
        .query(`UPDATE data_approval_waiters SET used=1
      WHERE request=? AND session=? AND turn=? AND used=0 AND EXISTS (
        SELECT 1 FROM data_approval_requests WHERE id=? AND status='approved' AND (own_session=0 OR session=data_approval_waiters.session) AND json_array(json_extract(target,'$.engine'),json_extract(target,'$.host'),json_extract(target,'$.port'),json_extract(target,'$.database'),json_extract(target,'$.user'),json_extract(target,'$.branch.provider'),json_extract(target,'$.branch.name'))=?)`)
        .run(id, session, turn, id, targetKey(targetOf(source))).changes === 1
    );
  }
  /** The answer to a read's request, for `session`, which opened or joined it. */
  readOutcome(id: string, session: string): ReadOutcome | null {
    const row = this.db
      .query<
        {
          status: "approved" | "denied" | "pending";
          reason: string | null;
          session: string;
          own_session: number;
        },
        [string]
      >("SELECT status,reason,session,own_session FROM data_approval_requests WHERE id=?")
      .get(id);

    if (!row) return null;

    if (row.own_session === 1 && row.session !== session)
      return { status: "expired", reason: TEAMMATE_ANSWERED };

    return row.status === "denied"
      ? { status: "denied", reason: row.reason }
      : { status: row.status };
  }
  outcome(id: string, session: string) {
    return this.writes.outcome(id) ?? this.readOutcome(id, session);
  }
}
