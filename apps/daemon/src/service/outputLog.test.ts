import { afterEach, expect, test } from "bun:test";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Logger, Predicate } from "effect";
import { posixTest } from "../platform/testing.ts";
import { redactedLogger, registerLiveRedaction } from "../secrets/liveRedaction.ts";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import {
  daemonLogger,
  logStamp,
  OUTPUT_LOG,
  OUTPUT_LOG_PREVIOUS,
  outputRotation,
} from "./outputLog.ts";

const opened: Array<{ fd: number; dir: string }> = [];

afterEach(() => {
  for (const { fd, dir } of opened.splice(0)) {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A logs directory whose `daemon.out.log` is open as the service opens stdout, or not. */
const serviceLog = (flags: "a" | "w") => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-out-"));
  const fd = openSync(join(dir, OUTPUT_LOG), flags);
  opened.push({ fd, dir });

  return { dir, fd, read: (name: string) => readFileSync(join(dir, name), "utf8") };
};

/** What `program` prints through the Daemon's logger, a line each. */
const printed = (program: Effect.Effect<void>) => {
  const lines: Array<string> = [];
  const log = console.log;

  console.log = (...args: Array<unknown>) =>
    void lines.push(
      args.map((arg) => (Predicate.isString(arg) ? arg : Bun.inspect(arg))).join(" ")
    );

  try {
    Effect.runSync(
      program.pipe(
        Effect.provideService(Logger.CurrentLoggers, new Set([daemonLogger({ wrote: () => {} })]))
      )
    );
  } finally {
    console.log = log;
  }

  return lines;
};

const at = new Date(2026, 11, 5, 9, 4, 3, 7);

/** The Daemon never rolls its log over on Windows, so these rollovers can't run there. */
const rollsOver = posixTest("the service log never rolls over there");

rollsOver(
  "past its limit the log rolls over to daemon.out.1.log and carries on at its start",
  () => {
    const log = serviceLog("a");

    const rotation = outputRotation({
      dir: log.dir,
      fd: log.fd,
      maxBytes: 30,
      checkEvery: 2,
      now: () => at,
    });

    const line = (text: string) => {
      writeSync(log.fd, `${text}\n`);
      rotation.wrote();
    };

    // Checked after lines 1, 3, 5 and 7: only seven lines (36 bytes) pass 30.
    for (const text of ["one", "two", "three", "four", "five", "six", "seven", "eight"]) line(text);

    const marker = `[2026-12-05 09:04:03.007] INFO: daemon.out.log rolled over; earlier lines are in daemon.out.1.log\n`;

    expect(log.read(OUTPUT_LOG_PREVIOUS)).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\n");
    expect(log.read(OUTPUT_LOG)).toBe(`${marker}eight\n`);
  }
);

test("a log under its limit is left alone", () => {
  const log = serviceLog("a");
  const rotation = outputRotation({ dir: log.dir, fd: log.fd, maxBytes: 1024, checkEvery: 1 });

  writeSync(log.fd, "only line\n");
  rotation.wrote();

  expect(log.read(OUTPUT_LOG)).toBe("only line\n");
  expect(() => log.read(OUTPUT_LOG_PREVIOUS)).toThrow();
});

test("stdout that isn't the service log, or Windows, never rolls a file over", () => {
  const log = serviceLog("a");
  const other = serviceLog("a");
  writeSync(log.fd, "a long enough line\n");

  for (const rotation of [
    outputRotation({ dir: other.dir, fd: log.fd, maxBytes: 1, checkEvery: 1 }),
    outputRotation({ dir: log.dir, fd: log.fd, maxBytes: 1, checkEvery: 1, platform: "win32" }),
  ])
    rotation.wrote();

  expect(log.read(OUTPUT_LOG)).toBe("a long enough line\n");
});

rollsOver("without append mode it rolls over once and then stops", () => {
  const log = serviceLog("w");
  const rotation = outputRotation({ dir: log.dir, fd: log.fd, maxBytes: 4, checkEvery: 1 });

  writeSync(log.fd, "first batch\n");
  rotation.wrote();
  writeSync(log.fd, "second batch\n");
  rotation.wrote();

  expect(log.read(OUTPUT_LOG_PREVIOUS)).toBe("first batch\n");
});

test("each line is stamped with its date", () => {
  expect(logStamp(at)).toBe("2026-12-05 09:04:03.007");

  const lines = printed(Effect.logInfo("listening"));

  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(
    /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\] INFO \(#\d+\): listening$/
  );
});

const VALUE = "tskey-auth-k3y-never-logged";

/** Every way a line can quote a secret: its text, a cause, an object's field and an annotation. */
const quoting = Effect.gen(function* () {
  yield* Effect.logWarning(`could not run "echo ${VALUE}"`);
  yield* Effect.logError("reaction failed", Cause.fail(new Error(`bad key ${VALUE}`)));
  yield* Effect.logError("refused", { harness: "claude", detail: { said: VALUE } });
  yield* Effect.logInfo("annotated").pipe(Effect.annotateLogs({ command: VALUE }));
});

test("no line shows a live secret, wherever the line quotes it (ENG-1775)", () => {
  const live = printed(
    Effect.scoped(
      Effect.andThen(
        registerLiveRedaction(() => sessionRedaction([VALUE])),
        quoting
      )
    )
  );

  expect(live).toHaveLength(4);

  for (const line of live) {
    expect(line).toContain("[secret]");
    expect(line).not.toContain(VALUE);
  }

  // Once the secret expires, lines print as they always did.
  expect(printed(quoting).filter((line) => line.includes(VALUE))).toHaveLength(4);
});

test("a wrapped logger is handed no live secret, in a message or a cause (ENG-1775)", () => {
  const lines: Array<string> = [];

  const recorder = Logger.make<unknown, void>(
    (entry) => void lines.push(Bun.inspect(entry.message), Cause.pretty(entry.cause))
  );

  Effect.runSync(
    Effect.scoped(
      Effect.andThen(
        registerLiveRedaction(() => sessionRedaction([VALUE])),
        quoting
      )
    ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([redactedLogger(recorder)])))
  );

  expect(lines.join("\n")).toContain("bad key [secret]");
  expect(lines.join("\n")).not.toContain(VALUE);
});
