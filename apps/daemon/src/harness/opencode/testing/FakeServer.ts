/**
 * A scriptable stand-in for `opencode serve` 2.x: real HTTP, SSE and WebSockets on loopback,
 * basic auth, one `/api/event` stream for every directory, and canned answers for the routes
 * the driver calls. Tests push events with `emit`, read what the driver sent from `requests`,
 * and call the MCP servers the driver hosts through `mcp`.
 */
import { type PermissionMode, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Schema, Semaphore, Stream } from "effect";
import { HarnessEvent, type HarnessSession, type OpenOptions } from "../../HarnessDriver.ts";
import { openSession, type SessionDeps } from "../OpenCodeSession.ts";
import type { Payload, PermissionRuleset } from "../protocol.ts";
import type { OpenCodeServer } from "../Server.ts";

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  /** The request's `location[directory]`, from its query. */
  readonly directory: string | null;
  readonly body: Payload;
}

type Handler = (request: RecordedRequest) => Payload;

const decodeSent = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json));

const decodeId = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }));

/** A sent prompt's body with `minted` for its id: whether it is one the driver made. */
export const promptOf = (body: Payload): Schema.JsonObject => {
  const { id, ...rest } = decodeSent(body);

  return { ...rest, minted: /^"msg_[0-9a-f]{32}"$/.test(JSON.stringify(id)) };
};

/** The inbox id the driver minted for a sent prompt. */
export const inboxIdOf = (body: Payload): string => decodeId(body).id;

/** An MCP server the driver hosts over a client-MCP WebSocket. */
export interface HostedMcp {
  readonly name: string;
  readonly directory: string | null;
  /** Sends one JSON-RPC request and resolves with the driver's answer. */
  readonly request: (method: string, params?: Schema.JsonObject) => Promise<Payload>;
  /** Sends one JSON-RPC notification; `lastId` is the id of the last request sent. */
  readonly notify: (method: string, params: Schema.JsonObject) => void;
  readonly lastId: () => number;
}

export interface FakeServer {
  readonly url: string;
  readonly password: string;
  readonly requests: Array<RecordedRequest>;
  /** Sends one event to every open `/api/event` stream. */
  readonly emit: (payload: Payload) => void;
  /** Ends every open `/api/event` stream, as a server that went away would. */
  readonly dropEvents: () => void;
  /** How many `/api/event` streams are open now; a session that closed has left. */
  readonly openStreams: () => number;
  /** How many times `a lease’s restartServer` ran. */
  readonly restarts: () => number;
  /** Overrides a route, e.g. `respond("GET /api/session/active", () => ({ data: {} }))`. */
  readonly respond: (route: string, handler: Handler) => void;
  /** The requests to a route so far (`"POST /api/session/ses_1/prompt"`). */
  readonly sent: (route: string) => ReadonlyArray<RecordedRequest>;
  /** The MCP servers hosted now, by name. */
  readonly mcp: () => ReadonlyArray<HostedMcp>;
  /** The session's ruleset as last created or patched (a PATCH replaces it). */
  readonly rules: () => PermissionRuleset;
  /**
   * What OpenCode decides for an action: its build agent allows everything, then the
   * session's rules apply, the last match winning.
   */
  readonly decide: (action: string, resource?: string) => "allow" | "ask" | "deny";
  /** An `OpenCodeServer` whose lease hands out this fake. */
  readonly asServer: (passwordFile?: string) => OpenCodeServer;
  readonly stop: () => Promise<void>;
}

export const FAKE_SESSION_ID = "ses_fake1";

/** OpenCode's wildcard: `*` any run of characters, `?` one, the rest literal. */
const wildcard = (pattern: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`,
    "s"
  );

const data = (value: Payload) => ({ data: value });

interface Socket {
  readonly name: string;
  readonly directory: string | null;
}

export const makeFakeServer = (options: { readonly sessionId?: string } = {}): FakeServer => {
  const password = "fake-password";
  const sessionId = options.sessionId ?? FAKE_SESSION_ID;
  const requests: Array<RecordedRequest> = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let leases = new Set<symbol>();
  const admission = Semaphore.makeUnsafe(1);
  let restarts = 0;
  const encoder = new TextEncoder();
  let rules: PermissionRuleset = [];
  let nextRpcId = 0;
  const hosted = new Map<Bun.ServerWebSocket<Socket>, Map<number, (answer: Payload) => void>>();

  const session = (directory: string, body: Payload) => {
    // SAFETY: the driver's session bodies are `SessionCreateBody`/`SessionUpdateBody`.
    const sent = body as {
      readonly permissions?: PermissionRuleset;
      readonly model?: object;
      readonly agent?: string;
    } | null;

    if (sent?.permissions !== undefined) rules = sent.permissions;

    return data({
      id: sessionId,
      projectID: "global",
      location: { directory },
      model: sent?.model,
      agent: sent?.agent,
    });
  };

  const base = `/api/session/${sessionId}`;

  const routes = new Map<string, Handler>([
    ["GET /api/info", () => ({ version: "2.4.3", pid: 1, urls: [], paths: { tmp: "/tmp" } })],
    ["POST /api/session", (r) => session(r.directory ?? "/", r.body)],
    [`GET ${base}`, () => session("/", null)],
    [
      `PATCH ${base}`,
      (r) => {
        session("/", r.body);

        return null;
      },
    ],
    [`POST ${base}/prompt`, () => data({ id: "msg_queued", sessionID: sessionId })],
    [`POST ${base}/command`, () => null],
    [`POST ${base}/compact`, () => data({ id: "msg_compact", sessionID: sessionId })],
    [`POST ${base}/model`, () => null],
    [`POST ${base}/agent`, () => null],
    [`POST ${base}/interrupt`, () => ({ interrupted: true })],
    [`GET ${base}/permission`, () => data([])],
    [`GET ${base}/form`, () => data([])],
    [`PUT /api/experimental/session/${sessionId}/instructions/entries/polaris`, () => null],
    ["GET /api/session/active", () => data({})],
    ["GET /api/model", () => data([])],
    ["GET /api/model/default", () => data(null)],
    ["GET /api/provider", () => data([])],
    ["GET /api/command", () => data([])],
    ["GET /api/skill", () => data([])],
    ["GET /api/experimental/usage/limits", () => data(null)],
  ]);

  const send = (controller: ReadableStreamDefaultController<Uint8Array>, payload: Payload) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));

  const eventStream = () => {
    let own: ReadableStreamDefaultController<Uint8Array> | null = null;

    return new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          own = controller;
          streams.add(controller);
          send(controller, { id: "evt_0", type: "server.connected", data: {} });
        },
        cancel: () => {
          if (own !== null) streams.delete(own);
        },
      }),
      { headers: { "content-type": "text/event-stream" } }
    );
  };

  const server = Bun.serve<Socket>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (req, bun) => {
      if (req.headers.get("authorization") !== `Basic ${btoa(`opencode:${password}`)}`)
        return new Response("unauthorized", { status: 401 });
      const url = new URL(req.url);
      const directory = url.searchParams.get("location[directory]");

      if (url.pathname === "/api/event") return eventStream();

      if (url.pathname === "/api/experimental/client-mcp")
        return bun.upgrade(req, { data: { name: url.searchParams.get("name") ?? "", directory } })
          ? undefined
          : new Response("expected a WebSocket", { status: 400 });
      const text = await req.text();
      const body: Payload = text ? JSON.parse(text) : undefined;
      const recorded = { method: req.method, path: url.pathname, directory, body };
      requests.push(recorded);
      const route = `${req.method} ${url.pathname}`;

      const handler =
        routes.get(route) ??
        (/^(POST|DELETE) \/api\/session\/[^/]+\/(permission|form|inbox)\/[^/]+(\/reply)?$/.test(
          route
        )
          ? () => null
          : undefined);

      if (handler === undefined) return new Response(`no fake route for ${route}`, { status: 404 });
      const result = handler(recorded);

      if (result instanceof Response) return result;

      return result === null ? new Response(null, { status: 204 }) : Response.json(result);
    },
    websocket: {
      open: (ws) => {
        hosted.set(ws, new Map());
      },
      message: (ws, message) => {
        // SAFETY: the driver answers with JSON-RPC responses, whose `id` the fake chose.
        const answer = JSON.parse(String(message)) as { readonly id?: number };
        const waiting = hosted.get(ws);

        if (answer.id === undefined || waiting === undefined) return;
        waiting.get(answer.id)?.(answer);
        waiting.delete(answer.id);
      },
      close: (ws) => {
        hosted.delete(ws);
      },
    },
  });

  const url = `http://127.0.0.1:${server.port}`;

  const decide: FakeServer["decide"] = (action, resource = "*") =>
    rules.findLast(
      (rule) => wildcard(rule.action).test(action) && wildcard(rule.resource).test(resource)
    )?.effect ?? "allow";

  return {
    url,
    password,
    requests,
    emit: (payload) => {
      for (const controller of streams) send(controller, payload);
    },
    dropEvents: () => {
      for (const controller of streams) controller.close();
      streams.clear();
    },
    openStreams: () => streams.size,
    respond: (route, handler) => {
      routes.set(route, handler);
    },
    sent: (route) => requests.filter((r) => `${r.method} ${r.path}` === route),
    mcp: () =>
      [...hosted].map(([ws, waiting]) => ({
        name: ws.data.name,
        directory: ws.data.directory,
        request: (method, params) =>
          new Promise<Payload>((resolve) => {
            const id = ++nextRpcId;
            waiting.set(id, resolve);
            ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
          }),
        notify: (method, params) =>
          void ws.send(JSON.stringify({ jsonrpc: "2.0", method, params })),
        lastId: () => nextRpcId,
      })),
    rules: () => rules,
    decide,
    restarts: () => restarts,
    asServer: (passwordFile = "/nonexistent/opencode-server.password") => ({
      lease: Effect.acquireRelease(
        admission.withPermits(1)(
          Effect.sync(() => {
            const token = Symbol();
            leases.add(token);

            return {
              url,
              password,
              opencodePath: "/usr/local/bin/opencode",
              token,
              restartServer: {
                owner: leases,
                stop: admission.withPermits(1)(
                  Effect.sync(() => {
                    if (!leases.has(token)) return false;
                    restarts += 1;
                    leases = new Set();

                    for (const controller of streams) controller.close();
                    streams.clear();

                    return true;
                  })
                ),
              },
              closeIfExclusive: (begin: Effect.Effect<boolean>) =>
                admission.withPermits(1)(
                  Effect.gen(function* () {
                    if (!leases.has(token) || leases.size !== 1 || !(yield* begin)) return false;
                    leases.delete(token);

                    for (const controller of streams) controller.close();
                    streams.clear();

                    return true;
                  })
                ),
            };
          })
        ),
        ({ token }) => Effect.sync(() => void leases.delete(token))
      ),
      passwordFile,
      running: Effect.succeed(true),
    }),
    stop: async () => {
      for (const controller of streams) controller.close();
      streams.clear();
      await server.stop(true);
    },
  };
};

// ---------------------------------------------------------------------------
// A session against the fake, recording its events

export type EventOf<T extends HarnessEvent["_tag"]> = Extract<HarnessEvent, { readonly _tag: T }>;

export const ofTag = <T extends HarnessEvent["_tag"]>(
  events: ReadonlyArray<HarnessEvent>,
  tag: T
) => events.filter(HarnessEvent.$is(tag));

export const CWD = "/repo";

const cleanup: Array<() => Promise<void> | void> = [];

/** Runs `fn` at the next `stopFakes`. */
export const onCleanup = (fn: () => Promise<void> | void) => {
  cleanup.push(fn);
};

/** Stops every fake server `withSession` started; call it from `afterEach`. */
export const stopFakes = async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
};

export interface Harness {
  readonly session: HarnessSession;
  readonly fake: FakeServer;
  readonly events: Array<HarnessEvent>;
  readonly emit: (...payloads: ReadonlyArray<unknown>) => void;
  /** The first event with `tag` (and matching `where`), waiting up to 15 seconds. */
  readonly waitFor: <T extends HarnessEvent["_tag"]>(
    tag: T,
    where?: (e: EventOf<T>) => boolean
  ) => Effect.Effect<EventOf<T>>;
  /** Waits until `ready` holds, up to 15 seconds. */
  readonly until: (ready: () => boolean, what: string) => Effect.Effect<void>;
}

export interface Options {
  readonly resumeCursor?: string;
  readonly permissionMode?: PermissionMode;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly setup?: (fake: FakeServer) => void;
  /** The Daemon's tool servers, the Plan Limit reporter and the session's attachments. */
  readonly deps?: Omit<SessionDeps, "server">;
  readonly open?: Partial<OpenOptions>;
}

const poll = (ready: () => boolean, describe: () => string) =>
  Effect.promise(async () => {
    const deadline = performance.now() + 15_000;

    while (!ready() && performance.now() < deadline) await Bun.sleep(10);

    if (!ready()) throw new Error(`timed out waiting for ${describe()}`);
  });

/** Opens a session against a fake server and runs `body`; the scope closes afterwards. */
export const withSession = async <A>(
  body: (h: Harness) => Effect.Effect<A, unknown>,
  options: Options = {}
) => {
  const fake = makeFakeServer({ sessionId: options.sessionId ?? FAKE_SESSION_ID });
  cleanup.push(fake.stop);
  options.setup?.(fake);
  const events: Array<HarnessEvent> = [];
  const waiters = new Set<() => void>();
  let collector: Fiber.Fiber<void> | null = null;

  const wake = () => {
    for (const notify of Array.from(waiters)) notify();
  };

  const program = Effect.gen(function* () {
    const session = yield* openSession(
      { ...options.deps, server: fake.asServer("/home/user/.polaris/opencode-server.password") },
      {
        sessionId: SessionId.make("5e551011-aaaa-4bbb-8ccc-000000000001"),
        cwd: options.cwd ?? CWD,
        permissionMode: options.permissionMode ?? "supervised",
        model: options.model ?? null,
        effort: options.effort ?? null,
        resumeCursor: options.resumeCursor ?? null,
        ...options.open,
      }
    );

    collector = yield* session.events.pipe(
      Stream.runForEach((e) =>
        Effect.sync(() => {
          events.push(e);
          wake();
        })
      ),
      Effect.forkDetach
    );

    const waitFor = <T extends HarnessEvent["_tag"]>(
      tag: T,
      where: (e: EventOf<T>) => boolean = () => true
    ) =>
      Effect.promise(() => {
        const match = () => ofTag(events, tag).find(where);
        const existing = match();

        if (existing !== undefined) return Promise.resolve(existing);

        const awaitEvent = (
          resolve: (event: EventOf<T>) => void,
          reject: (error: Error) => void
        ) => {
          const check = () => {
            const found = match();

            if (found === undefined) return;
            clearTimeout(timer);
            waiters.delete(check);
            resolve(found);
          };

          const onTimeout = () => {
            waiters.delete(check);
            reject(
              new Error(`timed out waiting for ${tag}; saw ${events.map((e) => e._tag).join(",")}`)
            );
          };

          const timer = setTimeout(onTimeout, 15_000);
          waiters.add(check);
        };

        return new Promise<EventOf<T>>(awaitEvent);
      });

    const emit = (...payloads: ReadonlyArray<unknown>) => {
      for (const payload of payloads) fake.emit(payload);
    };

    return yield* body({
      session,
      fake,
      events,
      emit,
      waitFor,
      until: (ready, what) => poll(ready, () => what),
    });
  });

  const result = await Effect.runPromise(Effect.scoped(program));

  if (collector !== null) await Effect.runPromise(Fiber.await(collector));

  return { result, events, fake };
};

export const turnInput = (
  turnId: string,
  prompt: string,
  model: string | null = null,
  effort: string | null = null
) => ({
  turnId: TurnId.make(turnId),
  prompt,
  attachments: [],
  model,
  effort,
});
