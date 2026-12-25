/**
 * A scriptable ACP agent for tests, run as its own process on stdio like a real
 * Harness. `FAKE_ACP_SCENARIO` names a JSON `Scenario`; every message it
 * receives is appended to `FAKE_ACP_LOG` as one JSON line; an `mcp` step's outcome is logged
 * as a `fake/mcp` message. It starts a stdio MCP server it was given the way a Harness does.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Option, Predicate, Schema } from "effect";
import { orderedOutput } from "./orderedOutput.ts";

const Json = Schema.Record(Schema.String, Schema.Unknown);

const Permission = Schema.Struct({ toolCall: Json, options: Schema.Array(Json) });

const Step = Schema.Union([
  /** Sends `session/update` with this update. */
  Schema.Struct({ update: Json, sessionId: Schema.optional(Schema.String) }),
  /** Sends an agent request without adding a session ID. */
  Schema.Struct({ request: Schema.Struct({ method: Schema.String, params: Json }) }),
  /** Appends a model call to the fake fx session journal. */
  Schema.Struct({ fxModelCall: Json }),
  /** Sends `session/request_permission` and waits for the answer. */
  Schema.Struct({ permission: Permission }),
  /** Waits until the test lets the next prompt step run. */
  Schema.Struct({ waitForFile: Schema.String }),
  /** Waits for `session/cancel`, then ends the Turn `cancelled`. */
  Schema.Struct({
    waitForCancel: Schema.Literal(true),
    latePermission: Schema.optional(Permission),
  }),
  Schema.Struct({ runTrue: Schema.Literal(true) }),
  /** Exits the process. */
  Schema.Struct({ exit: Schema.Int }),
  /** Lists the tools of the MCP server named `server` (default: the first) and calls one. */
  Schema.Struct({
    mcp: Schema.Struct({
      tool: Schema.String,
      arguments: Json,
      server: Schema.optional(Schema.String),
    }),
  }),
  /** Sends `elicitation/create` with these fields and waits for the answer. */
  Schema.Struct({ elicitation: Json }),
]);

export const Scenario = Schema.Struct({
  initialize: Schema.optional(Json),
  initializeError: Schema.optional(Schema.Struct({ code: Schema.Int, message: Schema.String })),
  /** Refuse a second session/new and record startup argv and PID as fake/spawn. */
  oneSessionPerConnection: Schema.optional(Schema.Boolean),
  /** A file the agent deletes before it answers `method`: a change made while a client waits. */
  removeOn: Schema.optional(Schema.Struct({ method: Schema.String, file: Schema.String })),
  /** What another process does to the workspace while the agent handles `method`. */
  meanwhile: Schema.optional(
    Schema.Struct({
      method: Schema.String,
      write: Schema.optional(Schema.String),
      remove: Schema.optional(Schema.Boolean),
      relink: Schema.optional(Schema.Struct({ link: Schema.String, to: Schema.String })),
      /** Never answer: only the change can end the wait. */
      hang: Schema.optional(Schema.Boolean),
    })
  ),
  /** A file the test creates to let the agent answer session/resume. */
  resumeGate: Schema.optional(Schema.String),
  /** A file the test creates to let the agent answer session/new. */
  newSessionGate: Schema.optional(Schema.String),
  resumeError: Schema.optional(Schema.Boolean),
  /** Start a TERM-resistant tool, optionally detached or deliberately orphaned. */
  spawnTool: Schema.optional(Schema.Literals(["grouped", "detached", "orphaned"])),
  /** A `/bin/sh` script run as a tool child at startup; the agent serves once it exits. */
  toolShell: Schema.optional(Schema.String),
  /** A JSON-RPC error `session/new` answers with (e.g. auth required). */
  newSessionError: Schema.optional(Schema.Struct({ code: Schema.Int, message: Schema.String })),
  /** A config choice the agent advertises but refuses to apply. */
  refuseConfigValue: Schema.optional(Schema.String),
  staleConfigValue: Schema.optional(Schema.String),
  legacyModeReportDelayMs: Schema.optional(Schema.Int),
  listedSessions: Schema.optional(
    Schema.Array(Schema.Struct({ sessionId: Schema.String, cwd: Schema.String }))
  ),
  sessionId: Schema.optional(Schema.String),
  fxJournal: Schema.optional(Schema.Boolean),
  /** `modes` and `configOptions` the session starts with. */
  setup: Schema.optional(
    Schema.Struct({
      modes: Schema.optional(Json),
      configOptions: Schema.optional(Schema.Array(Json)),
    })
  ),
  /** Updates `session/load` replays before it answers. */
  replay: Schema.optional(Schema.Array(Json)),
  /** One script per `session/prompt`, in order; the last one repeats. */
  prompts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        steps: Schema.Array(Step),
        stopReason: Schema.optional(Schema.String),
        error: Schema.optional(Schema.Struct({ code: Schema.Int, message: Schema.String })),
      })
    )
  ),
});

export type Scenario = typeof Scenario.Encoded;

type Step = typeof Step.Type;

const Received = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Json),
  result: Schema.optional(Schema.Unknown),
});

type Received = typeof Received.Type;

/** A message the fake agent writes. */
interface Outgoing {
  readonly id?: string | number | undefined;
  readonly method?: string;
  readonly params?: typeof Json.Type;
  readonly result?: typeof Json.Type;
  readonly error?: { readonly code: number; readonly message: string };
}

const scenario = Schema.decodeUnknownSync(Schema.fromJsonString(Scenario))(
  readFileSync(process.env.FAKE_ACP_SCENARIO ?? "", "utf8")
);

const decodeReceived = Schema.decodeUnknownOption(Schema.fromJsonString(Received));

const log = process.env.FAKE_ACP_LOG;

if (log && scenario.oneSessionPerConnection === true)
  appendFileSync(
    log,
    `${JSON.stringify({ method: "fake/spawn", params: { pid: process.pid, argv: process.argv.slice(2) } })}\n`
  );

if (log && scenario.spawnTool) {
  const { startFakeTool } = await import("./fakeTool.ts");
  await startFakeTool(log, scenario.spawnTool);
}

if (scenario.toolShell !== undefined)
  await Bun.spawn(["/bin/sh", "-c", scenario.toolShell], { stdin: "ignore", stdout: "ignore" })
    .exited;

/** The session the agent serves: its own, or the one a client resumed. */
let sessionId =
  scenario.sessionId ??
  (scenario.oneSessionPerConnection === true ? `fake-${process.pid}` : "fake-session");

const fxJournalPath = () =>
  log && scenario.fxJournal
    ? join(dirname(log), "fx", "sessions", "v2", sessionId, "log.jsonl")
    : null;

const fxModelCall = (data: typeof Json.Type) => {
  const path = fxJournalPath();

  if (path === null) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ type: "model_call", data })}\n`);
};

let opened = false;

const HttpServer = Schema.Struct({
  type: Schema.Literal("http"),
  name: Schema.String,
  url: Schema.String,
});

const StdioServer = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  args: Schema.Array(Schema.String),
  env: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
});

const decodeServers = Schema.decodeUnknownOption(
  Schema.Array(Schema.Union([HttpServer, StdioServer]))
);

type Server = typeof HttpServer.Type | typeof StdioServer.Type;

/** The MCP servers the last `session/new`, `load` or `resume` carried. */
let mcpServers: ReadonlyArray<Server> = [];

const adoptServers = (message: Received) => {
  mcpServers = Option.getOrElse(decodeServers(message.params?.mcpServers), () => []);
};

const adopt = (message: Received) => {
  const resumed = message.params?.sessionId;

  if (Predicate.isString(resumed)) sessionId = resumed;
  adoptServers(message);
};

/** A server's answer to one request. */
const Reply = Schema.Struct({
  id: Schema.Number,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});

type Reply = typeof Reply.Type;

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));

type McpRequest = (id: number, method: string, params: typeof Json.Type) => Promise<Reply | null>;

interface McpClient {
  readonly request: McpRequest;
  readonly close: () => void;
}

/** One MCP request as a stateless streamable-HTTP client sends it. */
const httpClient = (url: string): McpClient => ({
  request: async (id, method, params) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });

    return Option.getOrNull(decodeReply(await response.text()));
  },
  close: () => {},
});

/** The server as its own process: the agent's env plus the entry's, newline-delimited JSON-RPC. */
const stdioClient = (server: typeof StdioServer.Type): McpClient => {
  const child = Bun.spawn([server.command, ...server.args], {
    env: { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });

  const replies = new Map<number, (reply: Reply) => void>();

  void (async () => {
    let rest = "";

    for await (const chunk of child.stdout) {
      const lines = (rest + new TextDecoder().decode(chunk)).split("\n");
      rest = lines.pop() ?? "";

      for (const line of lines)
        Option.map(decodeReply(line), (reply) => replies.get(reply.id)?.(reply));
    }
  })();

  return {
    request: (id, method, params) =>
      new Promise((resolve) => {
        replies.set(id, resolve);
        void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        void child.stdin.flush();
      }),
    close: () => void child.stdin.end(),
  };
};

const clientFor = (server: Server): McpClient =>
  "url" in server ? httpClient(server.url) : stdioClient(server);

const mcpCalls = async (
  client: McpClient,
  step: { readonly tool: string; readonly arguments: typeof Json.Type }
) => {
  const outcome = {
    initialize: await client.request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fake-acp", version: "1" },
    }),
    list: await client.request(2, "tools/list", {}),
    call: await client.request(3, "tools/call", { name: step.tool, arguments: step.arguments }),
  };

  client.close();

  return outcome;
};

const mcpStep = async (step: {
  readonly tool: string;
  readonly arguments: typeof Json.Type;
  readonly server?: string | undefined;
}) => {
  const server =
    step.server === undefined ? mcpServers[0] : mcpServers.find((s) => s.name === step.server);

  const outcome =
    server === undefined
      ? { error: "no such MCP server" }
      : await mcpCalls(clientFor(server), step);

  if (log) appendFileSync(log, `${JSON.stringify({ method: "fake/mcp", params: outcome })}\n`);
};

const output = orderedOutput();

const send = (message: Outgoing) => {
  output.send(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
};

let nextId = 1000;

const waiting = new Map<string | number, () => void>();

let cancelled: (() => void) | null = null;

let prompts = 0;

const request = (method: string, params: typeof Json.Type) =>
  new Promise<void>((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const update = (value: typeof Json.Type, target = sessionId) =>
  send({ method: "session/update", params: { sessionId: target, update: value } });

const waitForCancel = () =>
  new Promise<string>((resolve) => {
    cancelled = () => resolve("cancelled");
  });

const waitForFile = async (path: string) => {
  while (!existsSync(path)) await Bun.sleep(10);
};

/** Runs one step; a stop reason ends the Turn early. */
const runStep = async (step: Step): Promise<string | null> => {
  if ("update" in step) update(step.update, step.sessionId);
  else if ("request" in step) await request(step.request.method, step.request.params);
  else if ("fxModelCall" in step) fxModelCall(step.fxModelCall);
  else if ("permission" in step)
    await request("session/request_permission", { sessionId, ...step.permission });
  else if ("waitForFile" in step) await waitForFile(step.waitForFile);
  else if ("runTrue" in step) {
    if ((await Bun.spawn(["/usr/bin/true"]).exited) !== 0) return "cancelled";
  } else if ("waitForCancel" in step) {
    const stop = await waitForCancel();

    if (step.latePermission !== undefined)
      await request("session/request_permission", { sessionId, ...step.latePermission });

    return stop;
  } else if ("mcp" in step) await mcpStep(step.mcp);
  else if ("elicitation" in step)
    await request("elicitation/create", { sessionId, ...step.elicitation });
  else {
    await output.flushed();
    process.exit(step.exit);
  }

  return null;
};

const prompt = async (id: string | number | undefined) => {
  const scripts = scenario.prompts ?? [];
  const script = scripts[Math.min(prompts++, scripts.length - 1)];

  for (const step of script?.steps ?? []) {
    const stop = await runStep(step);

    if (stop !== null) return send({ id, result: { stopReason: stop } });
  }

  if (script?.error !== undefined) return send({ id, error: script.error });
  send({ id, result: { stopReason: script?.stopReason ?? "end_turn" } });
};

const setConfigOption = (message: Received) => {
  if (
    scenario.refuseConfigValue !== undefined &&
    message.params?.value === scenario.refuseConfigValue
  )
    return send({ id: message.id, error: { code: -32602, message: "config change refused" } });

  const configOptions = (scenario.setup?.configOptions ?? []).map((option) =>
    option.id === message.params?.configId && message.params?.value !== scenario.staleConfigValue
      ? { ...option, currentValue: message.params?.value }
      : option
  );

  send({ id: message.id, result: { configOptions } });
};

const resumeSession = async (message: Received) => {
  adopt(message);
  opened = true;
  const gate = scenario.resumeGate;

  if (gate !== undefined) await waitForFile(gate);

  if (scenario.resumeError)
    return send({ id: message.id, error: { code: -32600, message: "Cannot resume" } });
  send({ id: message.id, result: { ...scenario.setup } });
};

const newSession = async (message: Received) => {
  if (opened && scenario.oneSessionPerConnection === true)
    return send({
      id: message.id,
      error: { code: -32600, message: "One session per connection" },
    });

  if (scenario.newSessionError) return send({ id: message.id, error: scenario.newSessionError });

  adoptServers(message);
  opened = true;

  if (scenario.newSessionGate !== undefined) await waitForFile(scenario.newSessionGate);
  send({ id: message.id, result: { sessionId, ...scenario.setup } });
};

const handlers = {
  initialize: (m) =>
    send({
      id: m.id,
      ...(scenario.initializeError === undefined
        ? { result: scenario.initialize ?? { protocolVersion: 1, agentCapabilities: {} } }
        : { error: scenario.initializeError }),
    }),
  "session/new": (m) => void newSession(m),
  "session/load": (m) => {
    adopt(m);
    opened = true;

    for (const value of scenario.replay ?? []) update(value);

    send({ id: m.id, result: { ...scenario.setup } });
  },
  "session/resume": (m) => void resumeSession(m),
  "session/list": (m) => send({ id: m.id, result: { sessions: scenario.listedSessions ?? [] } }),
  "session/close": (m) => send({ id: m.id, result: {} }),
  "session/set_mode": (m) => {
    send({ id: m.id, result: {} });
    const delay = scenario.legacyModeReportDelayMs;

    if (delay !== undefined)
      setTimeout(
        () => update({ sessionUpdate: "current_mode_update", currentModeId: m.params?.modeId }),
        delay
      );
  },
  "session/set_config_option": setConfigOption,
  "session/prompt": (m) => void prompt(m.id),
  "session/cancel": () => cancelled?.(),
} satisfies Record<string, (message: Received) => void>;

const isHandled = (method: string): method is keyof typeof handlers => method in handlers;

/** Whether the agent then leaves the request unanswered. */
const meddle = ({ write, remove, relink, hang }: NonNullable<Scenario["meanwhile"]>) => {
  if (write !== undefined) {
    writeFileSync(write, "{}");

    if (remove === true) rmSync(write);
  }

  if (relink !== undefined) {
    unlinkSync(relink.link);
    symlinkSync(relink.to, relink.link, "dir");
  }

  return hang === true;
};

const onMessage = (message: Received) => {
  if (message.method === undefined) {
    if (message.id !== undefined) waiting.get(message.id)?.();

    return;
  }

  if (message.method === scenario.removeOn?.method) rmSync(scenario.removeOn.file, { force: true });

  if (message.method === scenario.meanwhile?.method && meddle(scenario.meanwhile)) return;

  if (isHandled(message.method)) handlers[message.method](message);
};

let buffer = "";

process.stdin.on("data", (chunk: Buffer) => {
  buffer += chunk.toString("utf8");
  let end = buffer.indexOf("\n");

  while (end >= 0) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    end = buffer.indexOf("\n");

    if (line === "") continue;

    if (log) appendFileSync(log, `${line}\n`);
    Option.map(decodeReceived(line), onMessage);
  }
});
