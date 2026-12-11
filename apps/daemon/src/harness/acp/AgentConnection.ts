/**
 * One ACP agent process and its JSON-RPC connection (newline-delimited JSON on
 * stdio). A process can serve one or more Agent Sessions:
 * `session/update` and session-scoped requests route by session ID. Cursor's
 * to-do extension routes by the tool call's owner instead.
 */
import { harnessProcesses } from "../processIdentity.ts";
import { appendFileSync } from "node:fs";
import type { FileSink } from "bun";
import { Deferred, Effect, Option, Predicate, Schema, type Scope } from "effect";
import { HarnessError } from "../HarnessDriver.ts";
import * as P from "./protocol.ts";
import { stopChild } from "../../platform/processes.ts";
import { readLines } from "../../lines.ts";
import { agentInput } from "./agentInput.ts";
import { spawnAgentProcess } from "./agentProcess.ts";
import { CURSOR_UPDATE_TODOS, type CursorTodoUpdate, decodeCursorTodos } from "./cursorTodos.ts";

/** What a session receives from the agent. */
export interface SessionRoute {
  readonly onUpdate: (update: P.RpcPayload) => void;
  readonly onRequest: (id: P.RpcId, method: string, params: P.RpcPayload) => void;
  readonly onCursorTodos?: (update: CursorTodoUpdate) => void;
}

export interface AgentConnection {
  readonly initialize: P.InitializeResponse;
  readonly request: <M extends P.RequestMethod>(
    method: M,
    params: P.ClientParams[M]
  ) => Effect.Effect<P.RpcPayload, HarnessError>;
  /** Like `request`, but keeps the agent's own error (its code tells auth failures apart). */
  readonly call: <M extends P.RequestMethod>(
    method: M,
    params: P.ClientParams[M]
  ) => Effect.Effect<P.RpcPayload, HarnessError | AgentRpcError>;
  readonly notify: (
    method: "session/cancel",
    params: P.ClientParams["session/cancel"]
  ) => Effect.Effect<void, HarnessError>;
  readonly respond: (id: P.RpcId, result: P.ClientResponse) => Effect.Effect<void, HarnessError>;
  readonly respondError: (
    id: P.RpcId,
    code: number,
    message: string
  ) => Effect.Effect<void, HarnessError>;
  /** Routes a session's traffic here until the scope closes. */
  readonly route: (
    sessionId: string,
    route: SessionRoute
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Completes when the process exits, with why (null when Polaris stopped it). */
  readonly closed: Deferred.Deferred<string | null>;
  /** Closes the ACP session if supported. The process is owned by its scope. */
  readonly closeSession: (sessionId: string) => Effect.Effect<void>;
  /** Waits for the child and its owned descendants to exit. */
  readonly awaitExit: Effect.Effect<void, HarnessError>;
  /** Ends the process now, under every session on it (`HarnessSession.restartServer`). */
  readonly stop: Effect.Effect<void>;
}

export type StopConnection = (
  conn: AgentConnection,
  begin: Effect.Effect<boolean>,
  exclusive: boolean
) => Effect.Effect<boolean>;

export interface SpawnOptions {
  readonly harness: string;
  readonly argv: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly clientVersion: string;
  /** Own and stop the child process tree with this connection. */
  readonly dedicated?: boolean;
  /** Publish the stop signal before waiting for initialize. */
  readonly onSpawn?: ((stop: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
}

/** This request lost its transport; unlike an AgentRpcError it has no answer from the agent. */
export class AgentDisconnected extends HarnessError {}

/** A JSON-RPC error the agent answered with; `code` tells auth and missing methods apart. */
export class AgentRpcError extends Schema.TaggedError<AgentRpcError>()("AgentRpcError", {
  method: Schema.String,
  code: Schema.Number,
  message: Schema.String,
}) {}

/** One JSON-RPC message the driver writes. */
interface OutgoingMessage {
  readonly id?: P.RpcId;
  readonly method?: string;
  readonly params?: P.ClientParams[keyof P.ClientParams];
  readonly result?: P.ClientResponse | Record<string, never>;
  readonly error?: { readonly code: number; readonly message: string };
}

const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(P.RpcMessage));

const decodeNotification = Schema.decodeUnknownOption(P.SessionNotification);

const decodeSessionScoped = Schema.decodeUnknownOption(Schema.Struct({ sessionId: Schema.String }));

const decodeToolCall = Schema.decodeUnknownOption(
  Schema.Struct({ sessionUpdate: Schema.Literal("tool_call"), toolCallId: Schema.String })
);

const isAgentRpcError = Predicate.isTagged("AgentRpcError");

/** `POLARIS_ACP_TRACE=<file>` appends every frame as `{dir, msg}` lines (fixtures, debugging). */
const trace = (dir: "in" | "out", raw: string) => {
  const file = process.env.POLARIS_ACP_TRACE;

  if (!file) return;
  appendFileSync(file, `${JSON.stringify({ dir, msg: raw })}\n`);
};

/** Calls `onLine` with each non-blank line of a byte stream, trimmed. */
const trimmedLines = async (
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
): Promise<void> => {
  for await (const raw of readLines(stream)) {
    const line = raw.trim();

    if (line !== "") onLine(line);
  }
};

/** Ends the agent's stdin; a dead agent's EPIPE, thrown or rejected, is ignored. */
const endInput = (stdin: Pick<FileSink, "end">) => {
  try {
    const ended = stdin.end();

    if (ended instanceof Promise) ended.then(undefined, () => {});
  } catch {
    // The agent is being stopped anyway; stopChild must still run.
  }
};

/** The last lines the agent wrote to stderr, for the error when it exits. */
const stderrTail = (stream: ReadableStream<Uint8Array>) => {
  const lines: Array<string> = [];

  void trimmedLines(stream, (line) => {
    lines.push(line);

    if (lines.length > 5) lines.shift();
  });

  return () => lines.join("\n");
};

/**
 * Spawns the agent, sends `initialize`, and returns the connection. Closing the
 * scope ends the process. Polaris never offers the agent file system or terminal
 * access (`fs`, `terminal` are false): the Harness uses its own tools. It does
 * offer form elicitation, so the agent can ask the user questions.
 */
export const spawnAgent = (
  options: SpawnOptions,
  spawnProcess = spawnAgentProcess
): Effect.Effect<AgentConnection, HarnessError, Scope.Scope> =>
  Effect.gen(function* () {
    const fail = (message: string, cause?: unknown) =>
      new HarnessError(
        cause === undefined
          ? { harness: options.harness, message }
          : { harness: options.harness, message, cause }
      );

    const closed = yield* Deferred.make<string | null>();

    const pending = new Map<
      string,
      Deferred.Deferred<P.RpcPayload, HarnessError | AgentRpcError>
    >();

    const routes = new Map<string, SessionRoute>();
    // Keep ownership until disconnect: a late request must not retarget a reused ID.
    const cursorToolOwners = options.harness === "cursor" ? new Map<string, string | null>() : null;
    let nextId = 1;
    let stopping = false;

    type Process = ReturnType<typeof spawnAgentProcess>;

    let retirement: Promise<boolean | void> | undefined;
    const unconfirmed = `${options.harness} tool process exit could not be confirmed`;

    const finish = (reason: string | null) => {
      if (Deferred.isDoneUnsafe(closed)) return;
      input.close();

      const disconnected = new AgentDisconnected({
        harness: options.harness,
        message: reason ?? `${options.harness} stopped`,
      });

      for (const deferred of pending.values())
        Deferred.doneUnsafe(deferred, Effect.fail(disconnected));
      pending.clear();
      cursorToolOwners?.clear();
      Deferred.doneUnsafe(closed, Effect.succeed(reason));
    };

    const retire = (agent: Process) =>
      (retirement ??= agent.retire?.().then((confirmed) => {
        if (confirmed === false) finish(unconfirmed);

        return confirmed;
      }));

    const awaitExit = (agent: Process) =>
      Effect.promise(async () => {
        const confirmed = await retirement;

        if (confirmed !== false) await agent.child.exited;

        return confirmed ?? (await retire(agent));
      }).pipe(
        Effect.flatMap((confirmed) =>
          confirmed === false ? Effect.fail(fail(unconfirmed)) : Effect.void
        )
      );

    const writeFailure = (cause: unknown) =>
      `Failed to write to ${options.harness}: ${cause instanceof Error ? cause.message : String(cause)}`;

    const input = agentInput({
      send: (line) => {
        const written = agent.child.stdin.write(line);

        // A Promise holds the line's unsent tail; a flush now could wipe it (CIF7R).
        return written instanceof Promise ? written : agent.child.stdin.flush();
      },
      onFailure: (cause) => {
        if (stopping) return;
        finish(writeFailure(cause));
        Effect.runSync(stop(agent));
      },
    });

    const stop = (agent: Process) =>
      Effect.sync(() => {
        if (stopping) return;
        stopping = true;
        void retire(agent);
        input.close();
        endInput(agent.child.stdin);

        if (agent.retire === undefined && agent.child.exitCode === null) stopChild(agent.child);
      });

    const release = (agent: Process) =>
      stop(agent).pipe(
        Effect.andThen(
          agent.retire === undefined
            ? Effect.void
            : awaitExit(agent).pipe(Effect.timeout("2 seconds"), Effect.ignore)
        )
      );

    const agent = yield* Effect.acquireRelease(
      Effect.try({
        try: () => spawnProcess(options.argv, options.dedicated === true, options.env),
        catch: (cause) => fail(`Failed to start ${options.argv[0]}`, cause),
      }),
      release
    );

    const { child: proc } = agent;

    if (process.platform !== "win32") {
      const unregister = harnessProcesses.register(proc.pid, {
        kind: "agentUnattributed",
        harnessServer: options.harness,
      });

      void proc.exited.then(unregister);
    }

    const tail = stderrTail(proc.stderr);

    if (options.dedicated) void proc.exited.then(() => retire(agent));

    if (options.onSpawn !== undefined) yield* options.onSpawn(stop(agent));

    const writeRaw = (message: OutgoingMessage) =>
      Effect.suspend(() => {
        if (stopping || Deferred.isDoneUnsafe(closed))
          return Effect.fail(
            new AgentDisconnected({
              harness: options.harness,
              message: `${options.harness} is no longer running`,
            })
          );

        return Effect.try({
          try: () => {
            const raw = JSON.stringify({ jsonrpc: "2.0", ...message });
            trace("out", raw);
            input.write(`${raw}\n`);
          },
          catch: (cause) => fail(writeFailure(cause), cause),
        });
      });

    const updateCursorTodos = (
      id: P.RpcId,
      params: P.RpcPayload,
      owners: ReadonlyMap<string, string | null>
    ) => {
      const update = decodeCursorTodos(params);

      if (Option.isNone(update))
        return writeRaw({
          id,
          error: { code: P.ErrorCode.invalidParams, message: "Invalid Cursor to-do update" },
        });

      const owner = owners.get(update.value.toolCallId);

      if (owner != null) routes.get(owner)?.onCursorTodos?.(update.value);

      return writeRaw({ id, result: {} });
    };

    const onRequest = (id: P.RpcId, method: string, params: P.RpcPayload) => {
      if (cursorToolOwners !== null && method === CURSOR_UPDATE_TODOS) {
        Effect.runFork(Effect.ignore(updateCursorTodos(id, params, cursorToolOwners)));

        return;
      }

      const scoped = decodeSessionScoped(params);
      const route = Option.isSome(scoped) ? routes.get(scoped.value.sessionId) : undefined;

      if (route !== undefined) return route.onRequest(id, method, params);
      Effect.runFork(
        writeRaw({
          id,
          error: { code: P.ErrorCode.methodNotFound, message: `Polaris does not handle ${method}` },
        })
      );
    };

    const onNotification = (params: P.RpcPayload) => {
      const notification = decodeNotification(params);

      if (Option.isNone(notification)) return;
      const { sessionId, update } = notification.value;

      if (cursorToolOwners !== null) {
        const call = decodeToolCall(update);

        if (Option.isSome(call)) {
          const { toolCallId } = call.value;
          const owner = cursorToolOwners.get(toolCallId);
          cursorToolOwners.set(
            toolCallId,
            owner === undefined || owner === sessionId ? sessionId : null
          );
        }
      }

      routes.get(sessionId)?.onUpdate(update);
    };

    const onLine = (raw: string) => {
      if (Deferred.isDoneUnsafe(closed)) return;
      trace("in", raw);
      const message = decodeMessage(raw);

      if (Option.isNone(message)) return;
      const { id, method, params, result, error } = message.value;

      if (method === "session/update") return onNotification(params);

      if (method !== undefined) {
        if (id !== undefined && id !== null) onRequest(id, method, params);

        return;
      }

      if (id === undefined || id === null) return;
      const deferred = pending.get(String(id));

      if (deferred === undefined) return;
      pending.delete(String(id));
      Deferred.doneUnsafe(
        deferred,
        error === undefined
          ? Effect.succeed(result)
          : Effect.fail(new AgentRpcError({ method: "", code: error.code, message: error.message }))
      );
    };

    void (async () => {
      await trimmedLines(proc.stdout, onLine);
      const code = await proc.exited;

      if ((await retire(agent)) === false) return;

      const reason = stopping
        ? null
        : [`${options.harness} exited (${code})`, tail()].filter(Boolean).join(": ");

      finish(reason);
    })();

    const rawRequest = <M extends P.RequestMethod>(method: M, params: P.ClientParams[M]) =>
      Effect.gen(function* () {
        const id = nextId++;
        const deferred = yield* Deferred.make<P.RpcPayload, HarnessError | AgentRpcError>();
        pending.set(String(id), deferred);
        yield* writeRaw({ id, method, params }).pipe(
          Effect.tapError(() => Effect.sync(() => pending.delete(String(id))))
        );

        return yield* Deferred.await(deferred);
      }).pipe(
        Effect.mapError((e) =>
          isAgentRpcError(e) ? new AgentRpcError({ method, code: e.code, message: e.message }) : e
        )
      );

    const initialized = yield* rawRequest("initialize", {
      protocolVersion: P.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        // Form questions reach the user as Needs You; URL mode isn't offered.
        elicitation: { form: {} },
      },
      clientInfo: { name: "polaris", title: "Polaris", version: options.clientVersion },
    } satisfies P.ClientParams["initialize"]).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError((e) => {
        if (
          options.harness === "fx" &&
          isAgentRpcError(e) &&
          e.code === -32600 &&
          /^(Saved credential storage is unavailable|Credential refresh is temporarily unavailable)\b/.test(
            e.message
          )
        )
          return fail(
            "fx couldn't access or refresh its saved credentials. Run fx login on this host and check that the daemon can access the credential store, then retry.",
            e
          );

        return fail(`${options.harness} did not initialize: ${e.message}`, e);
      }),
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(P.InitializeResponse)(result).pipe(
          Effect.mapError((e) => fail(`Unexpected initialize response from ${options.harness}`, e))
        )
      )
    );

    if (initialized.protocolVersion !== P.PROTOCOL_VERSION)
      return yield* fail(
        `${options.harness} speaks ACP v${initialized.protocolVersion}; Polaris speaks v${P.PROTOCOL_VERSION}`
      );

    const request: AgentConnection["request"] = (method, params) =>
      rawRequest(method, params).pipe(
        Effect.catchTag("AgentRpcError", (e) =>
          Effect.fail(fail(`${method}: ${e.message} (code ${e.code})`, e))
        )
      );

    return {
      initialize: initialized,
      request,
      call: rawRequest,
      notify: (method, params) => writeRaw({ method, params }),
      respond: (id, result) => writeRaw({ id, result }),
      respondError: (id, code, message) => writeRaw({ id, error: { code, message } }),
      route: (sessionId, route) =>
        Effect.acquireRelease(
          Effect.sync(() => void routes.set(sessionId, route)),
          () => Effect.sync(() => void routes.delete(sessionId))
        ),
      closed,
      closeSession: (sessionId) =>
        initialized.agentCapabilities?.sessionCapabilities?.close != null
          ? request("session/close", { sessionId }).pipe(Effect.timeout("2 seconds"), Effect.ignore)
          : Effect.void,
      awaitExit: awaitExit(agent),
      stop: stop(agent),
    } satisfies AgentConnection;
  });

/** Capture the connection at the request, even when this session later replaces its process. */
export const ownerControls = (current: () => AgentConnection, stop?: StopConnection) => ({
  ownerExit: () => current().awaitExit.pipe(Effect.catch(() => Effect.never)),
  closeIfExclusive: (begin: Effect.Effect<boolean>) =>
    stop?.(current(), begin, true) ?? Effect.succeed(false),
  restartServer: () => {
    const owner = current();

    return { owner, stop: stop?.(owner, Effect.succeed(true), false) ?? Effect.succeed(false) };
  },
});
