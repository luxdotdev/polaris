import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, type Workspace } from "@polaris/protocol";
import { Effect } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../engine/testing.ts";
import { diagnosticsBundle, LOG_TAIL_BYTES } from "./index.ts";

const HOME = "/Users/planted-user";

const ENV_SECRET = "planted-env-secret-71c9";

const TOKEN = "ghp_PLANTEDplantedPLANTEDplanted0042";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const startSession = (workspace: Workspace, sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Rename the PROMPTWORDS helper",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

const plantedLogs = () => {
  const dir = join(tempDir(), "logs");
  mkdirSync(dir, { recursive: true });
  const filler = "x".repeat(200);
  const old = Array.from({ length: LOG_TAIL_BYTES / 200 + 10 }, () => filler).join("\n");
  writeFileSync(join(dir, "daemon.out.log"), `${old}\nfirst kept line\n`);
  writeFileSync(
    join(dir, "daemon.err.log"),
    [
      `spawn claude in ${HOME}/code/app with ANTHROPIC_API_KEY=${ENV_SECRET}`,
      `git push https://bot:${TOKEN}@github.com/acme/app.git failed`,
      `env value ${ENV_SECRET} echoed by a tool`,
      "",
    ].join("\n")
  );
  writeFileSync(join(dir, "notes.txt"), "not a log");

  return dir;
};

test("the bundle has the logs and a Turns CSV, and no planted secret, token or home path", async () => {
  const driver = makeFakeDriver("claude");
  const failed = SessionId.make("s-diag-failed");
  const stopped = SessionId.make("s-diag-stopped");
  const logsDir = plantedLogs();

  const bundle = await Effect.runPromise(
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

      yield* startSession(workspace, failed);
      const failing = driver.latest(failed)!;
      failing.emit(
        HarnessEvent.TurnEnded({
          turnId: failing.turns[0]!.turnId,
          status: "failed",
          error: `401 from api, token ${TOKEN}, cwd ${HOME}/code/app`,
        })
      );
      yield* waitFor((m) => m.sessions.get(failed)?.session.state === "failed");

      yield* startSession(workspace, stopped);
      const stopping = driver.latest(stopped)!;
      stopping.emit(
        HarnessEvent.TurnEnded({
          turnId: stopping.turns[0]!.turnId,
          status: "interrupted",
          error: null,
        })
      );
      yield* waitFor((m) => m.sessions.get(stopped)?.turns[0]?.status === "interrupted");

      return yield* diagnosticsBundle({
        logsDir,
        redaction: { home: HOME, secrets: [ENV_SECRET] },
        now: new Date("2026-12-05T12:00:00Z"),
      });
    }).pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );

  expect(bundle.files.map((file) => file.name)).toEqual([
    "README.txt",
    "turns.csv",
    "daemon.err.log",
    "daemon.out.log",
  ]);

  const everything = bundle.files.map((file) => file.text).join("\n");
  const leaks = [ENV_SECRET, "PLANTED", HOME, "PROMPTWORDS"].filter((s) => everything.includes(s));
  expect(leaks).toEqual([]);

  const text = (name: string) => bundle.files.find((file) => file.name === name)!.text;
  expect(text("daemon.err.log")).toContain("spawn claude in ~/code/app");
  const out = text("daemon.out.log");
  expect(out.length).toBeLessThanOrEqual(LOG_TAIL_BYTES);
  expect(out.endsWith("first kept line\n")).toBe(true);
  expect(out.split("\n")[0]).toHaveLength(200);

  const [header, ...rows] = text("turns.csv").trim().split("\r\n");
  expect(header).toBe(
    "session_id,harness,turn,status,started_at,ended_at,duration_ms,interrupt_requested_at,interrupt_unconfirmed_at,interrupt_acknowledged_at,interrupt_ms,failure"
  );
  expect(bundle.turns).toBe(2);

  const row = (sessionId: string) => rows.find((line) => line.startsWith(sessionId))!.split(",");
  const stoppedRow = row(stopped);
  expect(stoppedRow.slice(1, 4)).toEqual(["claude", "1", "interrupted"]);
  expect(stoppedRow[9]).toBe(stoppedRow[5]);
  expect(stoppedRow[9]).not.toBe("");

  const failedRow = row(failed);
  expect(failedRow[3]).toBe("failed");
  expect(failedRow[9]).toBe("");
  expect(failedRow.slice(11).join(",")).toContain("401 from api");
});
