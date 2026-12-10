import { type Cause, Deferred, Effect, Option, Queue, Schema, type Scope } from "effect";
import type { HarnessError } from "../../HarnessDriver.ts";
import type { AppServer } from "../AppServer.ts";
import type { Outgoing, RpcId, RpcPayload } from "../protocol.ts";
import { codexError, Incoming, type RpcConnection } from "../RpcConnection.ts";
import { FAKE_EFFECTIVE_CONFIG, FAKE_USER_AGENT, turn } from "./session.ts";

export const TEAR_THREAD = "thr_tear";

const TurnStartParams = Schema.Struct({
  approvalPolicy: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  input: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
});

const decodeTurnStartParams = Schema.decodeUnknownOption(TurnStartParams);

const SettingsParams = Schema.Struct({
  collaborationMode: Schema.Struct({ mode: Schema.String }),
});

const decodeSettingsParams = Schema.decodeUnknownOption(SettingsParams);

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

/** Every `turn/start` the server received, including those it steered into a busy turn. */
export interface TurnStartRequest extends SentTurnRecord {
  readonly steered: boolean;
  readonly approvalPolicy: string | null;
  /** The thread's collaboration mode when the request arrived. */
  readonly collaboration: string;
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
  readonly turnStartRequests: Array<TurnStartRequest>;
  /** The most `turn/start` RPCs ever awaiting a reply at once. */
  readonly maxTurnStartOverlap: () => number;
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
  const turnStartRequests: Array<TurnStartRequest> = [];
  let collaboration = "default";
  let maxOverlap = 0;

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
        const reply = yield* Deferred.await(deferred);
        const settings = decodeSettingsParams(params);

        if (Option.isSome(settings)) collaboration = settings.value.collaborationMode.mode;

        return reply;
      }

      if (method === "turn/start") {
        // Like Codex's `start_or_steer_turn`: a busy thread takes the input into its active turn.
        const active = activeServerTurns({ sentTurnStarts, startedTurns, completedTurns })[0];
        const codexTurnId = active ?? `ct_${nextCodexTurn++}`;
        const decoded = decodeTurnStartParams(params);
        const model = Option.isSome(decoded) ? (decoded.value.model ?? null) : null;
        const effort = Option.isSome(decoded) ? (decoded.value.effort ?? null) : null;
        const prompt = Option.isSome(decoded) ? (decoded.value.input[0]?.text ?? "") : "";

        const approvalPolicy = Option.isSome(decoded)
          ? (decoded.value.approvalPolicy ?? null)
          : null;

        const deferred = yield* Deferred.make<RpcPayload, HarnessError>();
        pendingTurnStarts.push({ id: nextRpcId++, codexTurnId, prompt, model, effort, deferred });
        maxOverlap = Math.max(maxOverlap, pendingTurnStarts.length);
        const record = { codexTurnId, prompt, model, effort };
        turnStartRequests.push({
          ...record,
          steered: active !== undefined,
          approvalPolicy,
          collaboration,
        });

        if (active === undefined) sentTurnStarts.push(record);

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
    turnStartRequests,
    maxTurnStartOverlap: () => maxOverlap,
    notify,
    requestApproval,
    emitAsyncQuestion,
    replyTurnStart,
    replyCollab,
    startTuiTurn,
    close,
  };
};
