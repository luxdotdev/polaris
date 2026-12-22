/**
 * Test helpers: the fake agent as a Harness binary running one scenario, the
 * messages it received, and a session's events as they arrive.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema, Stream } from "effect";
import { newTempDir, removeTempDir } from "../../../platform/tempDir.testing.ts";
import { HarnessEvent, type HarnessSession } from "../../HarnessDriver.ts";
import type { Scenario } from "./fakeAgent.ts";

const Received = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  result: Schema.optional(Schema.Unknown),
});

export type Received = typeof Received.Type;

const decodeReceived = Schema.decodeUnknownSync(Schema.fromJsonString(Received));

export interface FakeBinary {
  readonly dir: string;
  /** An executable that runs the fake agent on `scenario`. */
  readonly binary: string;
  /** Every JSON-RPC message the agent received, in order. */
  readonly received: () => ReadonlyArray<Received>;
  readonly methods: () => ReadonlyArray<string>;
  readonly remove: () => void;
}

/** Windows runs no shell script: the fake is a `.cmd` that sets the scenario and runs Bun. */
const windowsBinary = (dir: string) => join(dir, "copilot.cmd");

export const fakeBinary = (scenario: Scenario): FakeBinary => {
  const dir = newTempDir("polaris-acp-");
  const scenarioPath = join(dir, "scenario.json");
  const log = join(dir, "received.jsonl");
  const agent = join(import.meta.dir, "fakeAgent.ts");

  if (scenario.fxJournal) mkdirSync(join(dir, "fx"));
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(log, "");
  const binary = process.platform === "win32" ? windowsBinary(dir) : join(dir, "copilot");

  if (process.platform === "win32")
    writeFileSync(
      binary,
      [
        "@echo off",
        `set "FAKE_ACP_SCENARIO=${scenarioPath}"`,
        `set "FAKE_ACP_LOG=${log}"`,
        `"${process.execPath}" "${agent}" %*`,
        "",
      ].join("\r\n")
    );
  else {
    writeFileSync(
      binary,
      `#!/bin/sh\nFAKE_ACP_SCENARIO='${scenarioPath}' FAKE_ACP_LOG='${log}' exec '${process.execPath}' '${agent}' "$@"\n`
    );
    chmodSync(binary, 0o755);
  }

  const received = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => decodeReceived(line));

  return {
    dir,
    binary,
    received,
    methods: () => received().flatMap((m) => (m.method === undefined ? [] : [m.method])),
    remove: () => removeTempDir(dir),
  };
};

export interface Collected {
  /** Every event so far. */
  readonly events: Array<HarnessEvent>;
  /** Resolves with the `count`th event with this tag, seen already or still to come. */
  readonly waitFor: (tag: HarnessEvent["_tag"], count?: number) => Promise<HarnessEvent>;
}

/** An event's tag, with the error a Turn or the agent ended with. */
const describeEvent = (event: HarnessEvent): string =>
  (HarnessEvent.$is("TurnEnded")(event) || HarnessEvent.$is("Exited")(event)) &&
  event.error !== null
    ? `${event._tag}: ${event.error}`
    : event._tag;

/** Drains a session's events into an array as they arrive. */
export const collect = (session: HarnessSession): Collected => {
  const events: Array<HarnessEvent> = [];
  const waiters: Array<() => void> = [];

  void Effect.runPromise(
    Stream.runForEach(session.events, (event) =>
      Effect.sync(() => {
        events.push(event);

        // Names an agent's unexpected end (exit code, signal, stderr tail) next to a CI failure.
        if (HarnessEvent.$is("Exited")(event) && event.error !== null)
          console.error(`fake agent exited: ${event.error}`);

        if (HarnessEvent.$is("TurnEnded")(event) && event.error !== null)
          console.error(`Turn ${event.turnId} ended ${event.status}: ${event.error}`);

        for (const wake of waiters.splice(0)) wake();
      })
    )
  );

  const waitFor = (tag: HarnessEvent["_tag"], count = 1): Promise<HarnessEvent> => {
    const awaitEvent = (resolve: (event: HarnessEvent) => void, reject: (error: Error) => void) => {
      const onTimeout = () => {
        reject(new Error(`no ${tag} in ${JSON.stringify(events.map(describeEvent))}`));
      };

      const timer = setTimeout(onTimeout, 15_000);

      const check = () => {
        const found = events.filter((event) => event._tag === tag)[count - 1];

        if (found === undefined) return void waiters.push(check);
        clearTimeout(timer);
        resolve(found);
      };

      check();
    };

    return new Promise(awaitEvent);
  };

  return { events, waitFor };
};
