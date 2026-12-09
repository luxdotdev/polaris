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
    const pass = () => indexLogs(writer, discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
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
    await indexLogs(writerOver(db), discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
    expect(queryBuckets(db, { ...range, harness: null })).toMatchObject([
      { harness, tokens: { input: 70, cacheRead: 30, cacheWrite: 0, output: 20, reasoning: 5 } },
    ]);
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
    await indexLogs(writer, discoverLogs({ ...host.env, XDG_DATA_HOME }, [harness]));
    expect(queryBuckets(db, range)).toEqual([]);
    expect(writer.file(path)).toBeNull();
  } finally {
    host.cleanup();
  }
});
