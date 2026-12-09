import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openUsageDb } from "./db.ts";
import { discoverLogs, indexLogs } from "./indexer.ts";
import { queryBuckets } from "./query.ts";
import { fixtureHost } from "./testing.ts";
import { writerOver } from "./writer.ts";

const native = "01a25c89-e013-76b2-a43a-4f4f4bcf04d5";

const logPath = (root: string, id = native) =>
  join(root, "muse", "sessions", "2026", "12", "09", id, "session.jsonl");

const fixtureCall = async () =>
  (await Bun.file(join(import.meta.dir, "fixtures", "muse-session.jsonl")).text()).split("\n")[1] ??
  "";

const harness = "muse";

const range = {
  from: Date.parse("2026-12-09"),
  to: Date.parse("2026-12-10"),
  harness,
  sessionId: null,
};

test("Muse resumes at the last complete line and deduplicates after a log is replaced", async () => {
  const host = fixtureHost();

  try {
    const XDG_DATA_HOME = join(host.root, "data");
    const path = logPath(XDG_DATA_HOME);
    const call = await fixtureCall();
    const replay = call.replace("01a25c89-ee8d-7d91-b509-638a5c53e1ed", native);

    const next = call
      .replace("8e0ea1f3-7bd1-43ff-a5e6-de63f3621f63", "00000000-0000-4000-8000-000000000001")
      .replace('"cache_read_tokens":30,"cache_write_tokens":0,', '"cache_write_tokens":10,');

    const large = `{"data":"${"x".repeat(700_000)}"}`;
    const prefix = `${large}\n${call}\n`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, prefix + next);

    using db = openUsageDb(":memory:");
    const writer = writerOver(db);

    const pass = async () =>
      indexLogs(writer, await discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));

    await pass();
    expect(writer.file(path)?.offset).toBe(Buffer.byteLength(prefix));
    expect(await pass()).toBe(0);
    appendFileSync(path, "\n");
    expect(await pass()).toBe(Buffer.byteLength(next) + 1);

    const replacement = `${path}.tmp`;
    writeFileSync(replacement, `${replay}\n${next}\n`);
    renameSync(replacement, path);
    await pass();
    expect(queryBuckets(db, range)).toMatchObject([
      {
        hour: "2026-12-09T20:00:00.000Z",
        sessionId: null,
        tokens: { input: 130, cacheRead: 60, cacheWrite: 10, output: 40, reasoning: 10 },
        reportedCost: null,
      },
    ]);
  } finally {
    host.cleanup();
  }
});

test("Muse keeps valid completions when a neighboring count exceeds the per-response ceiling", async () => {
  const host = fixtureHost();

  try {
    const XDG_DATA_HOME = join(host.root, "data");
    const call = await fixtureCall();

    const oversized = call
      .replace("8e0ea1f3-7bd1-43ff-a5e6-de63f3621f63", "00000000-0000-4000-8000-000000000001")
      .replace('"input_tokens":100', '"input_tokens":10000000001');

    const oversizedAlias = call
      .replace("8e0ea1f3-7bd1-43ff-a5e6-de63f3621f63", "00000000-0000-4000-8000-000000000002")
      .replace('"cached_tokens":30', '"cached_tokens":10000000001');

    host.appendText(logPath(XDG_DATA_HOME), `${call}\n${oversized}\n${oversizedAlias}`);

    using db = openUsageDb(":memory:");
    await indexLogs(writerOver(db), await discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
    expect(queryBuckets(db, { ...range, harness: null })).toMatchObject([
      { harness, tokens: { input: 70, cacheRead: 30, cacheWrite: 0, output: 20, reasoning: 5 } },
    ]);
  } finally {
    host.cleanup();
  }
});

test.each([
  { label: "inclusive Responses counters", raw: 100, read: 30, write: 10, cached: 30, input: 60 },
  {
    label: "separate Anthropic-style counters",
    raw: 100,
    read: 30,
    write: 10,
    cached: 40,
    input: 100,
  },
  {
    label: "a cache read larger than uncached input",
    raw: 25,
    read: 30,
    write: 0,
    cached: 30,
    input: 25,
  },
  {
    label: "a recorded inclusive prompt",
    raw: 100,
    read: 30,
    write: 10,
    cached: 40,
    prompt: 100,
    input: 60,
  },
  {
    label: "a recorded separate-cache prompt",
    raw: 100,
    read: 30,
    write: 10,
    cached: 30,
    prompt: 140,
    input: 100,
  },
])("Muse counts $label once", async ({ raw, read, write, cached, prompt, input }) => {
  const host = fixtureHost();

  try {
    const XDG_DATA_HOME = join(host.root, "data");
    const normalized = prompt === undefined ? "" : `,"prompt_tokens":${prompt}`;

    const call = (await fixtureCall()).replace(
      '"cache_read_tokens":30,"cache_write_tokens":0,"cached_tokens":30,"input_tokens":100',
      `"cache_read_tokens":${read},"cache_write_tokens":${write},"cached_tokens":${cached},"input_tokens":${raw}${normalized}`
    );

    host.appendText(logPath(XDG_DATA_HOME), call);

    using db = openUsageDb(":memory:");
    await indexLogs(writerOver(db), await discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
    expect(queryBuckets(db, range)).toMatchObject([
      { tokens: { input, cacheRead: read, cacheWrite: write, output: 20, reasoning: 5 } },
    ]);
  } finally {
    host.cleanup();
  }
});

test("Muse discovery and unchanged-file checks both yield during a populated history pass", async () => {
  const host = fixtureHost();

  try {
    const XDG_DATA_HOME = join(host.root, "data");
    const count = 512;

    for (let i = 0; i < count; i += 1) {
      const id = `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
      host.appendText(logPath(XDG_DATA_HOME, id), "{}");
    }

    using db = openUsageDb(":memory:");
    const writer = writerOver(db);
    let discoveryYielded = false;
    setImmediate(() => {
      discoveryYielded = true;
    });
    const files = await discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]);
    expect(discoveryYielded).toBe(true);
    expect(files).toHaveLength(count);
    await indexLogs(writer, files);

    let checked = 0;

    const interveningChecks = new Promise<number>((resolve) =>
      setImmediate(() => resolve(checked))
    );

    const unchanged = indexLogs(writer, files, undefined, () => {
      checked += 1;
    });

    expect(await interveningChecks).toBeLessThan(count);
    expect(await unchanged).toBe(0);
    expect(checked).toBe(count);
  } finally {
    host.cleanup();
  }
});

test("Muse ignores symlink logs and records from another session", async () => {
  const host = fixtureHost();

  try {
    const XDG_DATA_HOME = join(host.root, "data");
    const path = logPath(XDG_DATA_HOME);
    const unrelated = join(host.root, "outside.jsonl");
    const call = await fixtureCall();
    host.appendText(unrelated, call);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(unrelated, path);
    host.appendText(logPath(XDG_DATA_HOME, "00000000-0000-4000-8000-000000000000"), call);
    host.appendText(
      join(XDG_DATA_HOME, "muse", "sessions", ".msp-view-g15", native, "session.jsonl"),
      call
    );

    using db = openUsageDb(":memory:");
    const writer = writerOver(db);
    await indexLogs(writer, await discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
    expect(queryBuckets(db, range)).toEqual([]);
    expect(writer.file(path)).toBeNull();
  } finally {
    host.cleanup();
  }
});
