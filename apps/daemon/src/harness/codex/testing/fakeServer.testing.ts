import { StepScheduler } from "@anomaly/tear/host/schedule";
import type { HostScheduler } from "@anomaly/tear/mbt";
import {
  type Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Scheduler,
  Schema,
  type Scope,
} from "effect";
import type { HarnessError } from "../../HarnessDriver.ts";
import type { AppServer } from "../AppServer.ts";
import type { Outgoing, RpcId, RpcPayload } from "../protocol.ts";
import { codexError, Incoming, type RpcConnection } from "../RpcConnection.ts";
import { FAKE_EFFECTIVE_CONFIG, FAKE_USER_AGENT, turn } from "./session.ts";

export const TEAR_THREAD = "thr_tear";

const TurnStartParams = Schema.Struct({
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  input: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
});

const decodeTurnStartParams = Schema.decodeUnknownOption(TurnStartParams);

/**
 * Deterministic Effect 4.0.0-rc.118 fiber scheduler backed by Tear's `StepScheduler`.
 * `@anomaly/tear/host/effect` imports Effect 4.1's `effect/crypto/SecureRandom`, which
 * does not exist in Polaris's pinned `effect@4.0.0-rc.118`.
 */
export class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private readonly queues = new Map<string, Array<() => void>>();
  private readonly labels = new Map<string, string>();
  private nextId = 1;
  private running: Array<{ done: boolean }> = [];
  private readonly maxOps: number;
  readonly context: Context.Context<never>;

  constructor(maxOps = 3) {
    this.maxOps = Math.max(3, maxOps);

    const scheduler: Scheduler.Scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= this.maxOps,
      makeDispatcher: () => {
        const id = String(this.nextId++);
        const queue: Array<() => void> = [];
        this.queues.set(id, queue);

        return {
          scheduleTask: (task) => {
            queue.push(task);
          },
          flush: () => {
            while (queue.length > 0) queue.shift()?.();
          },
        };
      },
    };

    this.context = Context.make(Scheduler.Scheduler, scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, this.maxOps)
    );
  }

  begin(schedule: Parameters<StepScheduler["begin"]>[0], continuation = false): void {
    this.steps.begin(schedule, continuation);
    this.running = [];
  }

  log() {
    return this.steps.log();
  }

  private runnableIds(): Array<string> {
    const out: Array<string> = [];

    for (const [id, q] of this.queues) if (q.length > 0) out.push(id);

    return out;
  }

  private async pumpUntil(stop: () => boolean): Promise<void> {
    for (let q = 0; q < 50_000; q++) {
      if (stop()) return;
      const ready = this.runnableIds();

      if (ready.length > 0) {
        const picked = this.steps.pick(
          ready.map((id) => {
            const label = this.labels.get(id);

            return label === undefined ? { id } : { id, label };
          })
        );

        this.queues.get(picked.id)?.shift()?.();
        continue;
      }

      await Promise.resolve();
      await Promise.resolve();

      if (stop() || this.runnableIds().length > 0) continue;

      return;
    }
  }

  async run<A, E>(eff: Effect.Effect<A, E>, label?: string): Promise<A> {
    const entry = { done: false };
    const fiber = Effect.runForkWith(this.context)(Effect.andThen(Effect.yieldNow, eff));

    if (label !== undefined) this.labels.set(String(this.nextId - 1), label);

    const promise = Fiber.await(fiber).pipe(
      Effect.flatMap(Exit.match({ onFailure: Effect.failCause, onSuccess: Effect.succeed })),
      Effect.runPromiseWith(this.context)
    );

    void promise.then(
      () => {
        entry.done = true;
      },
      () => {
        entry.done = true;
      }
    );
    this.running.push(entry);

    if (this.running.length >= this.steps.expectedCalls()) {
      const batch = this.running;
      this.running = [];
      await this.pumpUntil(() => batch.every((e) => e.done));
    }

    return promise;
  }

  async settle() {
    await this.pumpUntil(() => false);

    return { settled: true, reason: "idle", pendingIo: [], nextTimerNs: null };
  }

  teardown(): void {
    this.queues.clear();
    this.labels.clear();
    this.running = [];
  }
}

export interface PendingTurnRpc {
  readonly id: number;
  readonly codexTurnId: string;
  readonly prompt: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly deferred: Deferred.Deferred<RpcPayload, HarnessError>;
}

export interface PendingCollabRpc {
  readonly id: number;
  readonly deferred: Deferred.Deferred<RpcPayload, HarnessError>;
}

export interface ServerApproval {
  readonly rpcId: number;
  readonly turnId: string;
  readonly answered: boolean;
  readonly resolved: boolean;
}

export interface SentTurnRecord {
  readonly codexTurnId: string;
  readonly prompt: string;
  readonly model: string | null;
  readonly effort: string | null;
}

export interface FakeServer {
  readonly appServer: AppServer;
  readonly pendingTurnStarts: Array<PendingTurnRpc>;
  readonly pendingCollabs: Array<PendingCollabRpc>;
  readonly startedTurns: Array<string>;
  readonly tuiTurns: Set<string>;
  readonly completedTurns: Set<string>;
  readonly approvals: Array<ServerApproval>;
  readonly sentTurnStarts: Array<SentTurnRecord>;
  readonly staleTurnReplyFired: { value: boolean };
  readonly repliedBeforeStarted: { value: boolean };
  readonly tuiDuringPending: { value: boolean };
  readonly notify: (method: string, params: RpcPayload) => void;
  readonly requestApproval: (codexTurnId: string) => void;
  readonly emitAsyncQuestion: (codexTurnId: string) => void;
  readonly replyTurnStart: (index: number) => void;
  readonly replyCollab: (index: number) => void;
  readonly startTuiTurn: () => string | null;
  readonly close: () => void;
}

export const activeServerTurns = (server: {
  readonly sentTurnStarts: ReadonlyArray<SentTurnRecord>;
  readonly startedTurns: ReadonlyArray<string>;
  readonly completedTurns: ReadonlySet<string>;
}): Array<string> => {
  const known = new Set<string>([
    ...server.sentTurnStarts.map((t) => t.codexTurnId),
    ...server.startedTurns,
  ]);

  return [...known].filter((id) => !server.completedTurns.has(id));
};

const staticReply = (
  method: string,
  lastTurn: string | undefined
): { readonly value: RpcPayload } | null => {
  switch (method) {
    case "initialize":
      return { value: { userAgent: FAKE_USER_AGENT, codexHome: "/home/user/.codex" } };
    case "config/read":
      return { value: { config: FAKE_EFFECTIVE_CONFIG } };
    case "thread/start":
      return { value: { thread: { id: TEAR_THREAD }, model: "gpt-5" } };
    case "thread/unsubscribe":
      return { value: { status: "unsubscribed" } };
    case "turn/interrupt":
      return { value: {} };
    case "turn/steer":
      return { value: { turnId: lastTurn ?? "t_none" } };
    default:
      return null;
  }
};

export const createFakeServer = (): FakeServer => {
  let nextRpcId = 1;
  let nextServerRpcId = 1000;
  let nextCodexTurn = 1;
  let nextTuiTurn = 1;
  let nextAsyncMsg = 1;
  let mainIncoming: Queue.Queue<Incoming, Cause.Done> | null = null;
  let mainClosed: Deferred.Deferred<string | null> | null = null;

  const pendingTurnStarts: Array<PendingTurnRpc> = [];
  const pendingCollabs: Array<PendingCollabRpc> = [];
  const startedTurns: Array<string> = [];
  const tuiTurns = new Set<string>();
  const completedTurns = new Set<string>();
  const approvals: Array<ServerApproval> = [];
  const sentTurnStarts: Array<SentTurnRecord> = [];
  const staleTurnReplyFired = { value: false };
  const repliedBeforeStarted = { value: false };
  const tuiDuringPending = { value: false };

  const handleRequest = (
    method: string,
    params: Outgoing
  ): Effect.Effect<RpcPayload, HarnessError> =>
    Effect.gen(function* () {
      const immediate = staticReply(method, startedTurns.at(-1));

      if (immediate !== null) return immediate.value;

      if (method === "thread/settings/update") {
        const deferred = yield* Deferred.make<RpcPayload, HarnessError>();
        pendingCollabs.push({ id: nextRpcId++, deferred });

        return yield* Deferred.await(deferred);
      }

      if (method === "turn/start") {
        const codexTurnId = `ct_${nextCodexTurn++}`;
        const decoded = decodeTurnStartParams(params);
        const model = Option.isSome(decoded) ? (decoded.value.model ?? null) : null;
        const effort = Option.isSome(decoded) ? (decoded.value.effort ?? null) : null;
        const prompt = Option.isSome(decoded) ? (decoded.value.input[0]?.text ?? "") : "";
        const deferred = yield* Deferred.make<RpcPayload, HarnessError>();
        pendingTurnStarts.push({ id: nextRpcId++, codexTurnId, prompt, model, effort, deferred });
        sentTurnStarts.push({ codexTurnId, prompt, model, effort });

        return yield* Deferred.await(deferred);
      }

      return yield* codexError(`Unhandled fake RPC: ${method}`);
    });

  const makeConn = (): Effect.Effect<RpcConnection, HarnessError, Scope.Scope> =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<Incoming, Cause.Done>();
      const closed = yield* Deferred.make<string | null>();

      if (mainIncoming === null) {
        mainIncoming = incoming;
        mainClosed = closed;
      }

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Deferred.doneUnsafe(closed, Effect.succeed(null));
          Queue.endUnsafe(incoming);
        })
      );

      return {
        request: handleRequest,
        notify: () => Effect.void,
        respond: (rpcId: RpcId) =>
          Effect.sync(() => {
            const idx = approvals.findIndex((a) => a.rpcId === rpcId);

            if (idx >= 0) {
              const found = approvals[idx]!;
              approvals[idx] = { ...found, answered: true };
            }
          }),
        respondError: () => Effect.void,
        incoming,
        closed,
      } satisfies RpcConnection;
    });

  const notify = (method: string, params: RpcPayload) => {
    if (mainIncoming !== null)
      Queue.offerUnsafe(mainIncoming, Incoming.Notification({ method, params }));
  };

  const requestApproval = (codexTurnId: string) => {
    if (mainIncoming === null) return;
    const rpcId = nextServerRpcId++;
    approvals.push({ rpcId, turnId: codexTurnId, answered: false, resolved: false });
    Queue.offerUnsafe(
      mainIncoming,
      Incoming.Request({
        id: rpcId,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: TEAR_THREAD,
          turnId: codexTurnId,
          itemId: `cmd_${rpcId}`,
          startedAtMs: 0,
          kind: "command",
          environmentId: null,
          command: "echo hi",
          cwd: "/repo",
          reason: "test",
        },
      })
    );
  };

  const emitAsyncQuestion = (codexTurnId: string) => {
    const id = `async_${nextAsyncMsg++}`;
    notify("item/completed", {
      threadId: TEAR_THREAD,
      turnId: codexTurnId,
      completedAtMs: 0,
      item: {
        type: "agentMessage",
        id,
        text: "Need input",
        delivery: "async",
        questions: [{ title: `Question ${id}`, options: ["Yes", "No"] }],
      },
    });
  };

  const replyTurnStart = (index: number) => {
    const rpc = pendingTurnStarts[index];

    if (rpc === undefined) return;
    pendingTurnStarts.splice(index, 1);

    if (completedTurns.has(rpc.codexTurnId)) staleTurnReplyFired.value = true;

    if (!startedTurns.includes(rpc.codexTurnId) && !completedTurns.has(rpc.codexTurnId))
      repliedBeforeStarted.value = true;
    Deferred.doneUnsafe(rpc.deferred, Effect.succeed({ turn: turn(rpc.codexTurnId) }));
  };

  const replyCollab = (index: number) => {
    const rpc = pendingCollabs[index];

    if (rpc === undefined) return;
    pendingCollabs.splice(index, 1);
    Deferred.doneUnsafe(rpc.deferred, Effect.succeed({}));
  };

  const startTuiTurn = () => {
    if (activeServerTurns({ sentTurnStarts, startedTurns, completedTurns }).length > 0) return null;
    const id = `tui_${nextTuiTurn++}`;

    if (pendingCollabs.length > 0) tuiDuringPending.value = true;
    tuiTurns.add(id);
    startedTurns.push(id);
    notify("turn/started", { threadId: TEAR_THREAD, turn: turn(id) });

    return id;
  };

  const close = () => {
    if (mainClosed !== null) Deferred.doneUnsafe(mainClosed, Effect.succeed(null));

    if (mainIncoming !== null) Queue.endUnsafe(mainIncoming);
  };

  return {
    appServer: {
      socketPath: "/tmp/tear-codex.sock",
      stateFile: "/tmp/tear-codex.json",
      connect: makeConn(),
      restart: Effect.void,
    },
    pendingTurnStarts,
    pendingCollabs,
    startedTurns,
    tuiTurns,
    completedTurns,
    approvals,
    sentTurnStarts,
    staleTurnReplyFired,
    repliedBeforeStarted,
    tuiDuringPending,
    notify,
    requestApproval,
    emitAsyncQuestion,
    replyTurnStart,
    replyCollab,
    startTuiTurn,
    close,
  };
};
