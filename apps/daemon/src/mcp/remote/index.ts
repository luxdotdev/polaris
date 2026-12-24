/**
 * The Remote binding (apps/gateway/README.md, "The Remote binding"): the Polaris MCP's Remote
 * catalog as a Remote Agent reaches it through `remoteAgent.call`. Built per request from the
 * verified token; `delegate` and `session` only, and nothing user-only is reachable.
 */
import {
  DelegateInput,
  LegacySessionReplyInput,
  REMOTE_MORE_WORK,
  REMOTE_SUMMARY_MAX_MODELS,
  REMOTE_SUMMARY_MAX_SESSIONS,
  REMOTE_SUMMARY_MAX_WORKSPACES,
  RemoteHostSummary,
  RemoteHostTool,
  type RemoteToolResult,
  SessionToolInput,
} from "@polaris/protocol";
import { Effect, Match, Option, Predicate, Result, Schema } from "effect";
import { describeInputError, inputDecodeOptions } from "../inputIssues.ts";
import { delegate } from "./delegate.ts";
import { moreWork } from "./moreWork.ts";
import {
  mayStart,
  type RemoteCaller,
  remoteHold,
  type RemotePorts,
  sessionRef,
  startedBy,
} from "./ports.ts";
import { fail, outdated, USER_ONLY } from "./results.ts";
import { sessionTool } from "./session.ts";

export type { RemoteCaller, RemoteHarness, RemotePorts } from "./ports.ts";

/** The tools this Host serves a Remote Agent, as `hosts` reports them. */
export const REMOTE_TOOLS: ReadonlyArray<RemoteHostTool> = RemoteHostTool.literals;

/** Polaris MCP tools a Remote Agent may name but never reach: only the user may (ADR 0100). */
const USER_ONLY_TOOLS = new Set([
  "approve",
  "approvals",
  "answer_approval",
  "secret",
  "secrets",
  "provide_secret",
  "request_secret",
  "settings",
  "host_settings",
  "set_permission_mode",
]);

/** Fields no binding takes from its caller: who it is comes from the token (ADR 0119). */
const IDENTITY_FIELDS = ["role", "actor", "starter", "agent", "sessionId", "permissionMode"];

const Input = Schema.Record(Schema.String, Schema.Json);

const decodeInput = Schema.decodeUnknownOption(Input);

const inputError = (message: string, fix = "Correct that field and call again.") =>
  fail("E-INPUT", message, fix);

const decodeDelegate = Schema.decodeUnknownResult(DelegateInput);

const decodeSession = Schema.decodeUnknownResult(SessionToolInput);

const decodeLegacyReply = Schema.decodeUnknownResult(LegacySessionReplyInput);

const parsed = <T>(
  tool: string,
  decode: (
    input: typeof Input.Type,
    options: typeof inputDecodeOptions
  ) => Result.Result<T, Schema.SchemaError>,
  input: typeof Schema.Json.Type
) => {
  const object = Option.getOrNull(decodeInput(input));

  if (object === null) return { error: inputError("input must be an object") } as const;
  const identity = IDENTITY_FIELDS.find((field) => field in object);

  if (identity !== undefined)
    return { error: inputError(`${identity} is not an input: the Host decides it`) } as const;

  // The gateway resolved `host`; this Host ignores it.
  const { host: _host, ...rest } = object;
  const decoded = decode(rest, inputDecodeOptions);

  if (Result.isFailure(decoded)) {
    const refusal = describeInputError(tool, decoded.failure, rest);

    return { error: inputError(refusal.message, refusal.fix) } as const;
  }

  return { value: decoded.success } as const;
};

/**
 * @deprecated `session {session, reply}` from a gateway that predates `REMOTE_MORE_WORK`: the
 * Turn goes through `delegate`'s more work, then the session is read as before (ENG-1241).
 */
const legacyReply = (ports: RemotePorts, caller: RemoteCaller, input: typeof Schema.Json.Type) =>
  Effect.gen(function* () {
    const decoded = parsed("session", decodeLegacyReply, input);

    if ("error" in decoded) return decoded.error;
    const { reply, wait: _wait, file: _file, ...turn } = decoded.value;
    const sent = yield* moreWork(ports, caller, { ...turn, prompt: reply }, input);

    if (sent.isError) return sent;
    const { reply: _reply, requestId: _requestId, ...read } = decoded.value;

    return yield* sessionTool(ports, caller, read);
  });

/** Runs one Remote catalog tool as `caller`. An unknown tool or a bad input is a result, never a failure. */
export const remoteCall = (
  ports: RemotePorts,
  caller: RemoteCaller,
  tool: string,
  input: typeof Schema.Json.Type
): Effect.Effect<RemoteToolResult> =>
  Effect.suspend(() => {
    if (USER_ONLY_TOOLS.has(tool))
      return Effect.succeed(
        fail(
          "E-NOT-GRANTED",
          `${tool} is not available to remote agents on ${caller.config.hostName}`,
          `${USER_ONLY} Ask the user to do it in Polaris.`,
          null,
          "user"
        )
      );

    return Match.value(tool).pipe(
      Match.when("delegate", () => {
        const decoded = parsed("delegate", decodeDelegate, input);

        return "error" in decoded
          ? Effect.succeed(decoded.error)
          : delegate(ports, caller, decoded.value, input);
      }),
      Match.when("session", () => {
        if (Predicate.hasProperty(input, "reply")) return legacyReply(ports, caller, input);
        const decoded = parsed("session", decodeSession, input);

        return "error" in decoded
          ? Effect.succeed(decoded.error)
          : sessionTool(ports, caller, decoded.value);
      }),
      Match.orElse(() => Effect.succeed(outdated(caller.config.hostName, ports.version, tool)))
    );
  }).pipe(Effect.orDie);

/** What `hosts` shows of this Host (`remoteAgent.summary`). */
export const remoteSummary = Effect.fn("remote.summary")(function* (
  ports: RemotePorts,
  caller: RemoteCaller
) {
  // Reading starts no Harness's program: a caller that may only read gets what is known (ENG-1198).
  const starts = mayStart(caller);

  const harnesses = (yield* ports.harnesses(starts ? undefined : "cached")).filter(
    (harness) => harness.ready
  );

  const withModels = yield* Effect.forEach(
    harnesses,
    (harness, index) =>
      Effect.map(ports.models(harness.kind, starts ? "listed" : "cached"), (models) => ({
        kind: harness.kind,
        isDefault: index === 0,
        models: models.slice(0, REMOTE_SUMMARY_MAX_MODELS),
      })),
    { concurrency: "unbounded" }
  );

  const model = yield* ports.store.model;

  const sessions = [...model.sessions.values()].flatMap(({ session }) =>
    session.subagent !== undefined || ports.store.memoryPrivacy.exposed(session.id) ? [] : [session]
  );

  const lastUsed = new Map<string, string>();

  for (const session of sessions) {
    const seen = lastUsed.get(session.workspaceId);

    if (seen === undefined || seen < session.updatedAt)
      lastUsed.set(session.workspaceId, session.updatedAt);
  }

  const workspaces = [...model.workspaces.values()]
    .filter((workspace) => !workspace.hidden)
    .sort((a, b) =>
      (lastUsed.get(b.id) ?? b.registeredAt).localeCompare(lastUsed.get(a.id) ?? a.registeredAt)
    );

  const listed = sessions
    .filter((session) => session.state !== "archived" && session.worker == null)
    .sort(
      (a, b) =>
        Number(startedBy(b.starter, caller.agent)) - Number(startedBy(a.starter, caller.agent)) ||
        b.updatedAt.localeCompare(a.updatedAt)
    );

  const held = yield* remoteHold(model);

  return new RemoteHostSummary({
    version: ports.version,
    tools: [...REMOTE_TOOLS],
    capabilities: [REMOTE_MORE_WORK],
    grant: caller.config.grant,
    workspaces: workspaces
      .slice(0, REMOTE_SUMMARY_MAX_WORKSPACES)
      .map((workspace) => ({ name: workspace.name })),
    workspacesOmitted: Math.max(0, workspaces.length - REMOTE_SUMMARY_MAX_WORKSPACES),
    harnesses: withModels,
    sessions: listed
      .slice(0, REMOTE_SUMMARY_MAX_SESSIONS)
      .map((session) =>
        sessionRef(
          held(session).shown,
          model.workspaces.get(session.workspaceId)?.name ?? "",
          caller.agent
        )
      ),
    sessionsOmitted: Math.max(0, listed.length - REMOTE_SUMMARY_MAX_SESSIONS),
  });
});
