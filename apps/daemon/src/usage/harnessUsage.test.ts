import { afterEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { SessionId, type UsageBucket } from "@polaris/protocol";
import { Schema } from "effect";
import { openUsageDb } from "./db.ts";
import openCodeFixture from "./fixtures/opencode-v2-rows.json";
import { type Env, type UsageHarness } from "./indexer.ts";
import { queryBuckets } from "./query.ts";
import { inProcessRunner } from "./runner.ts";
import { type FixtureHost, fixtureHost } from "./testing.ts";
import { writerOver } from "./writer.ts";

const hosts: Array<FixtureHost> = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.cleanup();
});

const newHost = () => {
  const host = fixtureHost();
  hosts.push(host);

  return host;
};

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "fixtures", name), "utf8").trimEnd();

const sessionId = SessionId.make("linked-session");

const index = (db: Database, harness: UsageHarness, env: Env, native: string) => {
  const writer = writerOver(db);
  const runner = inProcessRunner({ db, writer, env, gcEveryBytes: Infinity });

  return {
    pass: () =>
      runner.run({
        op: "pass",
        harnesses: [harness],
        links: [{ harness, native, sessionId }],
        backfill: true,
      }),
    buckets: () => queryBuckets(db, { harness, sessionId: null, from: 0, to: 4e12 }),
    changes: runner.takeChanges,
  };
};

const totals = ({ tokens }: UsageBucket) => [
  tokens.input,
  tokens.cacheRead,
  tokens.cacheWrite,
  tokens.output,
  tokens.reasoning,
];

const fxLog = (home: string, id: string) => join(home, "sessions", "v2", id, "log.jsonl");

test("fx counts batched deltas and compaction with call Models and links nested children to the root", async () => {
  const host = newHost();
  const FX_HOME = join(host.root, "fx-override");
  const root = "fxSess000001";
  const child = "fxChld000001";
  host.appendText(fxLog(FX_HOME, root), fixture("fx-v2-root.jsonl"));
  host.appendText(fxLog(FX_HOME, child), fixture("fx-v2-child.jsonl"));
  host.appendText(
    fxLog(FX_HOME, "nested"),
    fixture("fx-v2-child.jsonl").replaceAll(child, "nested").replace(root, child)
  );
  host.appendText(fxLog(FX_HOME, ".tmp"), fixture("fx-v2-root.jsonl").replace(root, "hidden"));
  host.appendText(
    join(FX_HOME, "sessions", "legacy", "log.jsonl"),
    fixture("fx-v2-root.jsonl").replace(root, "legacy")
  );

  using db = openUsageDb(":memory:");
  const idx = index(db, "fx", { ...host.env, FX_HOME }, root);
  await idx.pass();

  expect(idx.buckets().map((b) => [b.sessionId, b.model, ...totals(b)])).toEqual([
    [sessionId, "gpt-6.2-sol", 34_400, 11_600, 0, 1_100, 120],
    [sessionId, "gpt-6.2-sol-fast", 5_400, 9_600, 0, 300, 120],
    [sessionId, "gpt-daybreak-blue-latest", 10_000, 0, 0, 200, 50],
  ]);
});

const fxRows = (db: Database) =>
  db.query("SELECT model, ts, input, output FROM usage ORDER BY ts, id").all();

const fxUsage = (ts: number, input_tokens: number, output_tokens: number) => ({
  kind: "set",
  key: "usage",
  ts,
  value: { input_tokens, output_tokens },
});

test.each([true, false])(
  "fx counts distinct batched calls with identical item clocks and counts (has seq: %s)",
  async (sequenced) => {
    const host = newHost();
    const native = "sess";
    const log = fxLog(join(host.home, ".fx"), native);
    const start = 1796119200000;
    const second = sequenced ? start + 1_000 : start;
    const ts = start + 1_001;

    const call = {
      kind: "item",
      type: "model_call",
      ts,
      data: {
        model: "first",
        at_ms: null,
        generation_id: null,
        input_tokens: 100,
        output_tokens: 20,
      },
    };

    host.append(
      log,
      { kind: "session_created", id: native },
      fxUsage(start, 100, 20),
      fxUsage(second, 200, 40)
    );

    using db = openUsageDb(":memory:");
    const idx = index(db, "fx", host.env, native);
    await idx.pass();
    expect(fxRows(db)).toEqual([]);

    host.append(
      log,
      { ...call, seq: sequenced ? 4 : undefined },
      { ...call, seq: sequenced ? 5 : undefined }
    );
    await idx.pass();
    expect(fxRows(db)).toEqual([
      { model: "first", ts: start, input: 100, output: 20 },
      { model: "first", ts: second, input: 100, output: 20 },
    ]);
  }
);

test("fx replays of the same sequence without at_ms leave new usage available", async () => {
  const host = newHost();
  const native = "sess";
  const log = fxLog(join(host.home, ".fx"), native);
  const start = 1796119200000;
  const second = start + 1_000;

  const first = {
    kind: "item",
    type: "model_call",
    seq: 3,
    ts: start,
    data: {
      model: "first",
      at_ms: null,
      generation_id: null,
      input_tokens: 100,
      output_tokens: 20,
    },
  };

  host.append(
    log,
    { kind: "session_created", id: native },
    fxUsage(start, 100, 20),
    first,
    fxUsage(second, 200, 40)
  );

  using db = openUsageDb(":memory:");
  const idx = index(db, "fx", host.env, native);
  await idx.pass();
  host.append(
    log,
    { ...first, ts: second },
    { ...first, ts: second, seq: 5, data: { ...first.data, model: "second" } }
  );
  await idx.pass();

  expect(fxRows(db)).toEqual([
    { model: "first", ts: start, input: 100, output: 20 },
    { model: "second", ts: second, input: 100, output: 20 },
  ]);
});

test.each(["present", "null"])(
  "fx replays do not consume an identical saved pending delta (generation ID: %s)",
  async (generation) => {
    const host = newHost();
    const native = "fxSess000001";
    const log = fxLog(join(host.home, ".fx"), native);
    const model = "gpt-daybreak-blue-latest";
    const transcript = fixture("fx-v2-root.jsonl");

    const lines = (
      generation === "null"
        ? transcript.replaceAll('"generation_id":"resp_synth_fx_0001"', '"generation_id":null')
        : transcript
    ).split("\n");

    const replay = lines.find((line) => line.includes('"seq":17')) ?? "";
    host.appendText(log, lines.slice(0, 16).join("\n"));
    host.append(
      log,
      { kind: "snapshot", state: { prefs: { fast_mode: true } } },
      {
        kind: "set",
        key: "usage",
        ts: 1796119240000,
        value: {
          input_tokens: 35000,
          output_tokens: 700,
          cache_read_tokens: 19600,
          cache_write_tokens: 10,
          reasoning_tokens: 180,
        },
      }
    );

    using db = openUsageDb(":memory:");
    const idx = index(db, "fx", host.env, native);
    await idx.pass();
    expect(idx.buckets().map((b) => b.model)).not.toContain(`${model}-fast`);

    host.appendText(log, replay);
    host.append(log, {
      kind: "item",
      type: "model_call",
      ts: 1796119240100,
      data: {
        model: "requested",
        served_model: model,
        generation_id: generation === "null" ? null : "new-generation",
        at_ms: 1796119240000,
        input_tokens: 10000,
        output_tokens: 200,
      },
    });
    await idx.pass();
    await idx.pass();

    expect(
      idx
        .buckets()
        .filter((b) => b.model.startsWith(model))
        .map((b) => [b.model, ...totals(b)])
    ).toEqual([
      [model, 10_000, 0, 0, 200, 50],
      [`${model}-fast`, 0, 10_000, 0, 200, 10],
    ]);
  }
);

test("Antigravity counts billed planner steps, including errors, and ignores full transcripts", async () => {
  const host = newHost();
  const native = "a1111111-2222-3333-4444-555555555555";

  const root = join(
    host.home,
    ".gemini",
    "antigravity-cli",
    "brain",
    native,
    ".system_generated",
    "logs"
  );

  const transcript = fixture("antigravity-transcript.jsonl");
  host.appendText(join(root, "transcript.jsonl"), transcript);
  host.append(join(root, "transcript.jsonl"), {
    type: "PLANNER_RESPONSE",
    step_index: 5,
    created_at: "not a date",
    model: "invalid",
    input_tokens: 123,
  });
  host.appendText(join(root, "transcript_full.jsonl"), transcript);
  host.append(join(root, "transcript_full.jsonl"), {
    type: "PLANNER_RESPONSE",
    step_index: 6,
    created_at: "2026-12-01T10:01:10Z",
    model: "full-only",
    input_tokens: 123,
  });

  using db = openUsageDb(":memory:");
  const idx = index(db, "antigravity", host.env, native);
  await idx.pass();
  expect(idx.buckets().map((b) => [b.sessionId, b.model, ...totals(b)])).toEqual([
    [sessionId, "gemini-4-neon-high", 15_000, 12_000, 0, 650, 0],
    [sessionId, "gemini-4-neon-medium", 1_500, 0, 0, 80, 0],
  ]);
});

const legacyTables = `
  CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);`;

const seedLegacy = (db: Database) => {
  db.run(legacyTables);
  const insert = db.query("INSERT INTO message VALUES (?, ?, ?, ?, ?)");

  for (const row of openCodeFixture.legacy_v1_message) {
    insert.run(
      row.id,
      row.session_id,
      row.time_created,
      row.time_updated,
      JSON.stringify(row.data)
    );
    insert.run(
      "legacy-only",
      row.session_id,
      row.time_created,
      row.time_updated,
      JSON.stringify({ ...row.data, modelID: "legacy" })
    );
    insert.run("malformed-v1", row.session_id, row.time_created, row.time_updated, "invalid json");
  }
};

const seedOpenCode = (db: Database, forkBoundary: string | null) => {
  db.run(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, fork_boundary TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 140)
    INSERT INTO session_message
      SELECT 'user-' || x, 'ses_synth_0001', 'user', -x, 1796119200000, 1796119200000, '{}' FROM n;
  `);
  const session = db.query("INSERT INTO session_v2 VALUES (?, ?, ?)");
  const message = db.query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");

  for (const row of openCodeFixture.session_v2)
    session.run(
      row.id,
      row.parent_id,
      row.fork_boundary === null ? null : (forkBoundary ?? row.fork_boundary)
    );

  for (const row of openCodeFixture.session_message)
    message.run(
      row.id,
      row.session_id,
      row.type,
      row.seq,
      row.time_created,
      row.time_updated,
      JSON.stringify(row.data)
    );
};

test.each([null, "1"])(
  "OpenCode v2 ignores legacy and fork copies (boundary override %s)",
  async (forkBoundary) => {
    const host = newHost();
    const XDG_DATA_HOME = join(host.root, "data");
    const path = join(XDG_DATA_HOME, "opencode", "opencode-beta.db");
    mkdirSync(dirname(path), { recursive: true });
    using source = new Database(path);
    seedLegacy(source);
    seedOpenCode(source, forkBoundary);

    using db = openUsageDb(":memory:");
    const idx = index(db, "opencode", { ...host.env, XDG_DATA_HOME }, "ses_synth_0001");
    await idx.pass();

    expect(
      idx.buckets().map((b) => [b.sessionId, b.model, ...totals(b), b.reportedCost?.usd ?? null])
    ).toEqual([
      [sessionId, "claude-agent/opus", 200, 14_000, 800, 500, 380, null],
      [null, "openai/gpt-6.2-sol", 5_000, 12_000, 0, 200, 0, null],
      [sessionId, "openai/gpt-6.2-sol", 4_000, 10_000, 0, 350, 100, 0.042],
      [sessionId, "opencode/seaglass-alpha-free", 3_000, 1_000, 0, 200, 50, null],
    ]);
  }
);

test("OpenCode reads v1-only databases set by OPENCODE_DB", async () => {
  const host = newHost();
  const OPENCODE_DB = join(host.root, "override.db");
  using source = new Database(OPENCODE_DB);
  seedLegacy(source);

  using db = openUsageDb(":memory:");
  const idx = index(db, "opencode", { ...host.env, OPENCODE_DB }, "ses_synth_0001");
  await idx.pass();

  expect(idx.buckets().map((b) => [b.sessionId, b.model, b.tokens.output])).toEqual([
    [sessionId, "claude-agent/legacy", 500],
    [sessionId, "claude-agent/opus", 500],
  ]);
});

test("OpenCode updates a counted partial message from WAL at the inclusive watermark", async () => {
  const host = newHost();
  const OPENCODE_DB = join(host.root, "stream.db");
  using source = new Database(OPENCODE_DB);
  source.run("PRAGMA journal_mode = WAL");
  seedOpenCode(source, null);
  const id = "msg_synth_fork_new_0002";
  const write = source.query("UPDATE session_message SET time_updated = ?, data = ? WHERE id = ?");

  const makeData = (output: number, completed?: number) =>
    JSON.stringify({
      time: { created: 1796119260000, completed },
      model: { id: "interrupted" },
      tokens: { input: 7, output, reasoning: 2 },
    });

  write.run(1796119268000, makeData(3), id);
  const size = statSync(OPENCODE_DB).size;

  using db = openUsageDb(":memory:");
  const idx = index(db, "opencode", { ...host.env, OPENCODE_DB }, "ses_synth_fork_0001");
  await idx.pass();
  expect(idx.buckets().find((b) => b.model === "interrupted")?.tokens.output).toBe(5);
  idx.changes();

  // The same updated timestamp can be written twice; finalizing can also move the hour.
  write.run(1796119268000, makeData(11, 1796122800000), id);
  expect(statSync(OPENCODE_DB).size).toBe(size);
  await idx.pass();
  expect(
    idx
      .buckets()
      .filter((b) => b.model === "interrupted")
      .map((b) => [b.sessionId, b.hour, b.tokens.output])
  ).toEqual([[sessionId, "2026-12-01T11:00:00.000Z", 13]]);
  expect(
    idx
      .changes()
      .filter((b) => b.model === "interrupted")
      .map((b) => b.tokens.output)
      .sort((a, b) => a - b)
  ).toEqual([0, 13]);
  await idx.pass();
  expect(idx.changes()).toEqual([]);
});

const BusyTimeout = Schema.Struct({ timeout: Schema.Number });

test("OpenCode skips a locked WAL without waiting for the lock and catches up next pass", async () => {
  const host = newHost();
  const OPENCODE_DB = join(host.root, "locked.db");
  using db = openUsageDb(":memory:");
  const idx = index(db, "opencode", { ...host.env, OPENCODE_DB }, "ses_synth_0001");

  {
    using source = new Database(OPENCODE_DB);
    source.run("PRAGMA locking_mode = EXCLUSIVE");
    source.run("PRAGMA journal_mode = WAL");
    seedLegacy(source);

    // SQLite sleeps on the Daemon's thread for up to the reader's busy timeout: read it at each BEGIN.
    const waits: Array<number> = [];
    // oxlint-disable-next-line typescript/unbound-method -- The spy below applies it to its own connection.
    const run = Database.prototype.run;

    const runs = spyOn(Database.prototype, "run").mockImplementation(function (
      this: Database,
      ...args
    ) {
      if (args[0] === "BEGIN" && this.filename === OPENCODE_DB)
        waits.push(
          Schema.decodeUnknownSync(BusyTimeout)(this.query("PRAGMA busy_timeout").get()).timeout
        );

      return run.apply(this, args);
    });

    try {
      await idx.pass();
    } finally {
      runs.mockRestore();
    }

    expect(waits).toEqual([0]);
    expect(idx.changes()).toEqual([]);
  }

  await idx.pass();
  expect(idx.changes().map((b) => b.model)).toEqual(["claude-agent/legacy", "claude-agent/opus"]);
});

test("OpenCode publishes valid buckets and keeps indexing after out-of-range message clocks", async () => {
  const host = newHost();
  const OPENCODE_DB = join(host.root, "bad-clocks.db");
  using source = new Database(OPENCODE_DB);
  source.run(legacyTables);
  const insert = source.query("INSERT INTO message VALUES (?, 'session', ?, ?, ?)");
  const valid = Date.parse("2026-12-01T10:00:00Z");
  const invalid = 9_007_199_254_740_991;

  const add = (id: string, created: number, updated: number, completed?: number) =>
    insert.run(
      id,
      created,
      updated,
      JSON.stringify({ role: "assistant", modelID: id, time: { completed }, tokens: { output: 1 } })
    );

  add("before", valid, valid);
  add("bad-row-clock", invalid, invalid);
  add("bad-watermark", valid, invalid);
  add("bad-created-clock", invalid, valid + 10_000, valid);
  add("bad-payload-clock", valid, valid + 10_000, invalid);

  using db = openUsageDb(":memory:");
  const idx = index(db, "opencode", { ...host.env, OPENCODE_DB }, "session");
  await idx.pass();
  expect(idx.changes().map((b) => [b.model, b.hour])).toEqual([
    ["before", "2026-12-01T10:00:00.000Z"],
  ]);

  add("after", valid + 1_000, valid + 1_000);
  await idx.pass();
  expect(idx.changes().map((b) => b.model)).toEqual(["after", "before"]);
});

test("OpenCode link publication is safe after rebuilding a v3 cache with a malformed hour", async () => {
  const host = newHost();
  const OPENCODE_DB = join(host.root, "messages.db");
  const path = join(host.root, "usage.sqlite");
  const valid = 1796119200000;
  const invalid = Number.MAX_SAFE_INTEGER;
  const native = "session";

  {
    using old = openUsageDb(path);
    old.run("UPDATE meta SET value = '3' WHERE key = 'schema'");
    old.run(
      `INSERT INTO usage (harness, native, ts, hour, model, input, cache_read, cache_write, output, reasoning)
       VALUES ('opencode', ?, ?, ?, 'test', 0, 0, 0, 1, 0)`,
      [native, invalid, Math.floor(invalid / 3_600_000) * 3_600_000]
    );
  }

  using source = new Database(OPENCODE_DB);
  source.run(`CREATE TABLE session_message (
    id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT
  )`);
  const insert = source.query("INSERT INTO session_message VALUES (?, ?, 'assistant', ?, ?, ?, ?)");
  const data = JSON.stringify({ model: { id: "test" }, tokens: { output: 1 } });
  insert.run("invalid", native, 1, invalid, invalid, data);
  insert.run("first", native, 2, valid, valid, data);

  using db = openUsageDb(path);
  const writer = writerOver(db);

  const runner = inProcessRunner({
    db,
    writer,
    env: { ...host.env, OPENCODE_DB },
    gcEveryBytes: Infinity,
  });

  const pass = () =>
    runner.run({ op: "pass", harnesses: ["opencode"], links: [], backfill: false });

  await pass();
  expect(runner.takeChanges().map((b) => b.tokens.output)).toEqual([1]);

  insert.run("second", native, 3, valid + 1_000, valid + 1_000, data);
  await pass();
  expect(runner.takeChanges().map((b) => b.tokens.output)).toEqual([2]);

  await runner.run({ op: "link", links: [{ harness: "opencode", native, sessionId }] });
  expect(runner.takeChanges().map((b) => [b.sessionId, b.hour, b.tokens.output])).toContainEqual([
    sessionId,
    "2026-12-01T10:00:00.000Z",
    2,
  ]);
  expect(db.query("SELECT ts FROM usage ORDER BY ts").all()).toEqual([
    { ts: valid },
    { ts: valid + 1_000 },
  ]);
});
