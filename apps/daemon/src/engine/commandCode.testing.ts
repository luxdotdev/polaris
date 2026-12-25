/** A worker's session on a worktree whose tree and snapshots a test moves by hand. */
import {
  type AgentSession,
  AttemptId,
  HostId,
  Turn,
  TurnId,
  TurnItem,
  SessionId,
} from "@polaris/protocol";
import { Struct } from "effect";
import { integrationBranch } from "../constellation/leadCheckout.ts";
import { initialRecord } from "../constellation/initialRecord.ts";
import { mergeFixture } from "../constellation/merge.testing.ts";
import { CommandSnapshots } from "../git/commandSnapshots.ts";
import { session } from "../store/worktreeFence.testing.ts";
import { emptyModel, type ReadModel } from "../store/model.ts";

export const WORKER = SessionId.make("worker");

export const TURN = TurnId.make("t1");

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

export const commandItem = (cwd: string, fields: Partial<Command> = {}) =>
  TurnItem.cases.CommandExecution.make({
    id: "c1",
    command: "bun test",
    cwd,
    realCwd: cwd,
    output: "",
    exitCode: null,
    status: "running",
    ...fields,
  });

export const passedItem = (cwd: string, fields: Partial<Command> = {}) =>
  commandItem(cwd, { exitCode: 0, status: "completed", ...fields });

/** A session working on an Attempt in `cwd`; `attempt: null` is one outside any Constellation. */
export const workerModel = (
  cwd: string,
  harness: AgentSession["harness"] = "codex",
  attempt: AttemptId | null = AttemptId.make("a1")
): ReadModel => {
  const turn = new Turn({
    id: TURN,
    sessionId: WORKER,
    index: 0,
    prompt: "work",
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    workerAttemptId: attempt,
  });

  return {
    ...emptyModel,
    sessions: new Map([
      [
        WORKER,
        {
          session: Struct.assign(session(WORKER, cwd), { harness }),
          titleLocked: false,
          turns: [turn],
          pending: new Map(),
          subagents: new Map(),
        },
      ],
    ]),
  };
};

/** The session leads a Constellation in `cwd`, whose only Attempt runs on another Host. */
export const remoteLeadModel = (cwd: string): ReadModel => {
  const { graph, attempt } = mergeFixture("a".repeat(40));

  const led = Struct.assign(graph, {
    leadSessionId: WORKER,
    leadBranch: integrationBranch(graph.id),
    attempts: [Struct.assign(attempt, { hostId: HostId.make("another") })],
  });

  return {
    ...workerModel(cwd, "codex", null),
    constellations: new Map([[graph.id, initialRecord(led)]]),
  };
};

export const treeId = (version: number) => version.toString(16).padStart(40, "0");

/** A worktree at `version`, whose snapshots are read when `settle` says so. */
export class HeldTree {
  version = 1;
  asked = 0;
  private waiting: Array<() => void> = [];

  readonly snapshots = new CommandSnapshots({
    budgetMs: 60_000,
    offMs: 60_000,
    hardMs: 60_000,
    snapshot: (cwd) => {
      this.asked++;
      const taking = Promise.withResolvers<{ root: string; tree: string; ms: number }>();
      this.waiting.push(() => taking.resolve({ root: cwd, tree: treeId(this.version), ms: 1 }));

      return taking.promise;
    },
  });

  get pending() {
    return this.waiting.length;
  }

  /** Reads the oldest snapshot asked for, and lets whoever waits for it go on. */
  async settle() {
    this.waiting.shift()?.();
    await Bun.sleep(0);
  }
}
