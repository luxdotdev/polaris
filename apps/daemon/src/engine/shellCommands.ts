/**
 * The user's shell commands (`RunShellCommand`) the Daemon runs for a Turn before the Harness
 * reads them. Each records one `CommandExecution` item of the user's (`origin: "user"`),
 * streamed as `ItemProgress`, and Interrupt stops it. Loaded when a session first runs one.
 */
import {
  type Attachment,
  DomainEvent,
  type SessionId,
  type TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { ShellCommandRun } from "../harness/HarnessDriver.ts";
import { cutRedacted, liveRedaction, shownSoFar } from "../secrets/liveRedaction.ts";
import { childEnv, repositoryEnv } from "../service/childEnv.ts";
import type { ServiceError } from "../services.ts";
import { LiveItem } from "../store/EventStore.ts";
import { terminalEnvironment } from "../terminal/environment.ts";
import type { EngineRuntime, Progress } from "./runtime.ts";
import { CAP_NOTE, runShell, SHELL_TIMEOUT_MS, type ShellExit } from "./shellRun.ts";

type Runtime = EngineRuntime["Service"];

/** How often streamed output may reach Clients while a command prints. */
const PROGRESS_INTERVAL_MS = 100;

/** A session's shell command, from the moment its Turn reaches the Harness until it is delivered. */
export interface ShellJob {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly controller: AbortController;
  /** Interrupt arrived: the Turn ends Interrupted and the Harness never reads it. */
  interrupted: boolean;
  /** Steers sent while it ran, for the Turn once the Harness has the command. */
  readonly steers: Array<{
    /** Its `Steer`'s `commandId`, which `RecallSteer` names. */
    readonly id: string;
    readonly text: string;
    readonly attachments: ReadonlyArray<Attachment>;
  }>;
  /** Stops it: the Turn ends Interrupted and the Harness never reads it. */
  readonly interrupt: () => void;
}

/** The id of the user's command item in its Turn. */
export const shellItemId = (turnId: TurnId) => `shell:${turnId}`;

const failureOf = (exit: ShellExit): string | null => {
  if (exit.ending === "timed-out") return `timed out after ${SHELL_TIMEOUT_MS / 60_000} minutes`;

  return exit.ending === "not-started" ? (exit.error ?? "it couldn't start") : null;
};

/**
 * Output cut at the cap, or by a command stopped short, keeps no part of a live secret the cut
 * fell inside; the cap's note stays after the cut.
 */
const cappedOutput = (output: string, stopped = false) => {
  const note = CAP_NOTE.exec(output);

  if (note === null) return stopped ? cutRedacted(output) : output;

  return `${cutRedacted(output.slice(0, note.index))}${note[0]}`;
};

/** What the user sees under the command: its output, then why it stopped short. */
const shownOutput = (exit: ShellExit, failure: string | null) => {
  const output = cappedOutput(exit.output, exit.ending !== "exited");

  return failure === null ? output : [output.trimEnd(), `Command ${failure}`].join("\n").trim();
};

/** The user's item, with live Secret Request values redacted from its text as it is recorded. */
const commandItem = (
  turnId: TurnId,
  {
    command,
    cwd,
    startedAt,
    output,
  }: { command: string; cwd: string; startedAt: string; output: string },
  end: { exitCode: number | null; status: "running" | "completed" | "failed" }
) => {
  const text = liveRedaction()?.text ?? ((value: string) => value);

  return TurnItem.cases.CommandExecution.make({
    id: shellItemId(turnId),
    command: text(command),
    cwd: text(cwd),
    startedAt,
    output: text(output),
    ...end,
    origin: "user",
  });
};

/** The session's command from now until `endShellJob`; Interrupt and steers reach it from here. */
export const beginShellJob = (rt: Runtime, sessionId: SessionId, turnId: TurnId): ShellJob => {
  const controller = new AbortController();

  const job: ShellJob = {
    sessionId,
    turnId,
    controller,
    interrupted: false,
    steers: [],
    interrupt: () => {
      job.interrupted = true;
      controller.abort();
    },
  };

  rt.shellJobs.get(sessionId)?.controller.abort();
  rt.shellJobs.set(sessionId, job);

  return job;
};

/** The Harness has it (or the Turn ended): Interrupt and steers go to the Harness again. */
export const endShellJob = (rt: Runtime, job: ShellJob): void => {
  if (rt.shellJobs.get(job.sessionId) === job) rt.shellJobs.delete(job.sessionId);
};

const progress = (rt: Runtime, job: ShellJob, item: TurnItem) => {
  const items = rt.progress.get(job.sessionId) ?? new Map<string, Progress>();

  items.set(item.id, { turnId: job.turnId, item, subagentId: null });
  rt.progress.set(job.sessionId, items);
  Effect.runSync(
    rt.store.publishEphemeral(
      LiveItem.ItemProgress({
        sessionId: job.sessionId,
        turnId: job.turnId,
        item,
        subagentId: null,
      })
    )
  );
};

/** Runs it in the session's directory, recording the user's item; null when interrupted. */
export const runShellJob = (
  rt: Runtime,
  job: ShellJob,
  command: string
): Effect.Effect<ShellCommandRun | null, ServiceError> =>
  Effect.gen(function* () {
    const model = yield* rt.store.model;
    const cwd = model.sessions.get(job.sessionId)?.session.cwd ?? process.cwd();

    const env = terminalEnvironment(model, cwd) === "repository" ? repositoryEnv() : childEnv();

    const fields = { command, cwd, startedAt: yield* rt.now, output: "" };
    const running = { exitCode: null, status: "running" } as const;
    let shownAt = 0;

    progress(rt, job, commandItem(job.turnId, fields, running));

    const exit = yield* Effect.promise(() =>
      runShell({
        command,
        cwd,
        env,
        signal: job.controller.signal,
        onOutput: (output) => {
          if (Date.now() - shownAt < PROGRESS_INTERVAL_MS) return;
          shownAt = Date.now();
          // A tail that may begin a live secret waits for the next update.
          const shown = CAP_NOTE.test(output) ? cappedOutput(output) : shownSoFar(output);

          progress(rt, job, commandItem(job.turnId, { ...fields, output: shown }, running));
        },
      })
    );

    const failure = failureOf(exit);
    const ok = exit.ending === "exited" && exit.exitCode === 0;

    const item = commandItem(
      job.turnId,
      { ...fields, output: shownOutput(exit, failure) },
      { exitCode: exit.exitCode, status: ok ? "completed" : "failed" }
    );

    rt.progress.get(job.sessionId)?.delete(item.id);
    yield* rt.recordFor(job.sessionId, () => [
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: job.sessionId,
        turnId: job.turnId,
        item,
        subagentId: null,
      }),
    ]);

    if (exit.ending === "interrupted") return null;

    return {
      command,
      stdout: exit.stdout,
      stderr: exit.stderr,
      exitCode: exit.exitCode,
      failure,
    };
  });
