/**
 * One Agent Session's view of one OpenCode session on the shared server.
 *
 * It holds a lease on the server for as long as it is open, subscribes to `/api/event`
 * before creating or resuming the OpenCode session, and hands every payload that names the
 * session (or a Subagent of it) to the translator. A TUI attached to the server works on
 * the same session, so its Turns show up here too.
 */
import { type ApprovalDecision, type Attachment, type RequestId } from "@polaris/protocol";
import { type Cause, Deferred, Effect, Queue, Schema, type Scope, Stream } from "effect";
import { statSync } from "node:fs";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import {
  type HarnessError,
  HarnessEvent,
  unsubmitted,
  type HarnessSession,
  type OpenOptions,
  type TurnInput,
} from "../HarnessDriver.ts";
import { ItemClock } from "../itemClock.ts";
import type { PlanLimitReporter } from "../limits/PlanLimitReporter.ts";
import type { ToolServers } from "../toolServers.ts";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { clientFor, type OpenCodeClient } from "./Client.ts";
import { readCommands, slashCommandOf } from "./commands.ts";
import { limitsReader } from "./limits.ts";
import { readModels } from "./models.ts";
import {
  agentFor,
  formReply,
  modelRef,
  parseModelId,
  permissionReply,
  promptInput,
} from "./mapping.ts";
import * as P from "./protocol.ts";
import { permissionsFor, sessionPermissions } from "./readOnly.ts";
import { type OpenCodeServer, opencodeError } from "./Server.ts";
import { OpenCodeSteers, recallFrom } from "./steers.ts";
import { sessionTools } from "./tools.ts";
import { type BrowserPolicy, translatorFor, type Translator } from "./translate.ts";

const decodeSession = P.dataDecoder(P.SessionInfo);

const decodeActive = P.dataDecoder(P.ActiveSessions);

const decodePermissions = P.dataDecoder(Schema.Array(P.PermissionRequest));

const decodeForms = P.dataDecoder(Schema.Array(P.FormInfo));

/** A Turn that compacts the session: OpenCode's TUI command, run through `/compact`. */
const isCompact = (prompt: string) => prompt.trim() === "/compact";

const CONNECT_TIMEOUT = "10 seconds";

/** How long before a Model with no known context window is looked up again. */
const WINDOWS_RETRY_MS = 2_000;

/** The instruction entry Polaris keeps on its sessions. */
const INSTRUCTIONS_KEY = "polaris";

/** What a mentioned path is on this Host (`mentionFiles`). */
const pathKind = (path: string): "file" | "folder" | null => {
  const stat = statSync(path, { throwIfNoEntry: false });

  if (stat === undefined) return null;

  return stat.isDirectory() ? "folder" : "file";
};

/** An inbox id of our own, so the message's `enqueued` event is known to be ours. */
const newInboxId = () => `msg_${crypto.randomUUID().replaceAll("-", "")}`;

/** argv for "Open in terminal": the password is read from its 0600 file, never put on a command line. */
export const attachCommand = (options: {
  readonly opencodePath: string;
  readonly passwordFile: string;
  readonly url: string;
  readonly sessionId: string;
  readonly cwd: string;
}): ReadonlyArray<string> => [
  "/bin/sh",
  "-c",
  'OPENCODE_PASSWORD="$(cat "$1")" exec "$2" --server "$3" --session "$4" "$5"',
  "opencode-attach",
  options.passwordFile,
  options.opencodePath,
  options.url,
  options.sessionId,
  options.cwd,
];

const modelOf = (id: string | null, variant: string | null) =>
  id === null
    ? Effect.succeed(null)
    : Effect.fromNullishOr(parseModelId(id)).pipe(
        Effect.map((model) => modelRef(model, variant)),
        Effect.mapError(() => opencodeError(`${id} isn't an OpenCode Model id (provider/model)`))
      );

const sameModel = (a: P.ModelRef | null, b: P.ModelRef) =>
  a !== null && a.providerID === b.providerID && a.id === b.id && a.variant === b.variant;

interface Opening {
  readonly client: OpenCodeClient;
  readonly cwd: string;
  readonly options: OpenOptions;
  readonly rules: P.PermissionRuleset;
  readonly agent: string;
}

/** Creates the OpenCode session, or checks the one being resumed exists; returns its id and Model. */
const createOrResume = ({ client, cwd, options, rules, agent }: Opening) =>
  Effect.gen(function* () {
    if (options.resumeCursor !== null) {
      const path = `/api/session/${encodeURIComponent(options.resumeCursor)}`;
      const found = decodeSession(yield* client.get(path));

      if (found === null)
        return yield* opencodeError(`OpenCode session ${options.resumeCursor} wasn't found`);
      yield* client.send("PATCH", path, { permissions: [...rules] } satisfies P.SessionUpdateBody);
      yield* client.send("POST", `${path}/agent`, { agent } satisfies P.SwitchAgentBody);

      return { id: found.id, model: found.model ?? null };
    }

    const model = yield* modelOf(options.model, options.effort);

    const body: P.SessionCreateBody = {
      location: { directory: cwd },
      permissions: [...rules],
      agent,
    };

    if (model !== null) body.model = model;
    const created = decodeSession(yield* client.send("POST", "/api/session", body));

    return created === null
      ? yield* opencodeError("Unexpected response creating an OpenCode session")
      : { id: created.id, model };
  });

const decodeMessage = P.dataDecoder(P.AssistantMessage);

const decodeRunning = P.decoder(P.RunningTool);

const recoverInput = Effect.fnUntraced(function* (
  client: OpenCodeClient,
  sessionPath: string,
  request: P.PermissionRequest
) {
  const source = request.source;

  if (!source?.messageID) return undefined;

  const message = yield* client
    .get(`${sessionPath}/message/${encodeURIComponent(source.messageID)}`)
    .pipe(
      Effect.map(decodeMessage),
      Effect.orElseSucceed(() => null)
    );

  if (message?.id !== source.messageID) return undefined;

  const matches = message.content
    .map(decodeRunning)
    .filter((tool) => tool?.id === source.id && tool.name === request.action);

  return matches.length === 1 ? matches[0]?.state.input : undefined;
});

/** A TUI may already have answered. If the request remains open, ask rather than retrying automatically. */
const replyRemembered = (
  client: OpenCodeClient,
  translator: Translator,
  request: P.PermissionRequest
) => {
  const path = `/api/session/${encodeURIComponent(request.sessionID)}/permission`;

  return client
    .send("POST", `${path}/${encodeURIComponent(request.id)}/reply`, { decision: "once" })
    .pipe(
      Effect.catch(() =>
        client.get(path).pipe(
          Effect.map(decodePermissions),
          Effect.orElseSucceed(() => null),
          Effect.map((pending) => {
            const current =
              pending === null
                ? request
                : pending.find((p) => p.id === request.id && p.sessionID === request.sessionID);

            if (current !== undefined) translator.openPermission(current);
          })
        )
      )
    );
};

/** On resume: a Turn already running (from the terminal) and the approvals it is waiting on. */
const catchUp = (
  client: OpenCodeClient,
  sessionPath: string,
  translator: Translator,
  browser: BrowserPolicy
) =>
  Effect.gen(function* () {
    const [sessionId] = translator.sessionIds();
    const active = decodeActive(yield* client.get("/api/session/active"));

    if (sessionId !== undefined && active !== null && sessionId in active)
      translator.adoptRunningTurn();

    for (const request of decodePermissions(yield* client.get(`${sessionPath}/permission`)) ?? []) {
      if (request.sessionID !== sessionId) continue;

      const input =
        request.action === browser.action || request.action === "shell"
          ? yield* recoverInput(client, sessionPath, request)
          : undefined;

      translator.openPermission(request, input);
    }

    for (const form of decodeForms(yield* client.get(`${sessionPath}/form`)) ?? [])
      translator.openForm(form);
  });

export interface SessionDeps extends ToolServers {
  readonly server: OpenCodeServer;
  readonly planLimits?: PlanLimitReporter["Service"] | undefined;
  /** Clock for item timestamps; injectable for tests. */
  readonly now?: (() => number) | undefined;
}

export const openSession = (
  deps: SessionDeps,
  options: OpenOptions
): Effect.Effect<HarnessSession, HarnessError, Scope.Scope> =>
  Effect.gen(function* () {
    let permissions = yield* sessionPermissions(options);
    let mode = options.permissionMode;
    const cwd = permissions.cwd;
    const scope = yield* Effect.scope;
    const handle = yield* deps.server.lease;
    const client = clientFor(handle);
    const events = yield* Queue.unbounded<HarnessEvent, Cause.Done>();
    const connected = yield* Deferred.make<void>();
    const clock = new ItemClock(deps.now);
    const limits = limitsReader(client, cwd, deps.planLimits);
    const isTurnEnd = HarnessEvent.$is("TurnEnded");
    let turnEnded = false;

    const offer = (event: HarnessEvent) => Queue.offerUnsafe(events, clock.stamp(event));
    const steers = new OpenCodeSteers(offer, (event) => Queue.offerUnsafe(events, event));

    const emit = (event: HarnessEvent) => {
      if (isTurnEnd(event)) {
        turnEnded = true;
        steers.end();
      }

      offer(event);
    };

    const browser: BrowserPolicy = {
      action: null,
      approvals: new BrowserApprovals(),
    };

    const translator = translatorFor(cwd, emit, options.resumeCursor, browser, steers);
    const abort = new AbortController();
    let closing = false;
    let finished = false;

    const finish = (error: string | null) => {
      if (finished) return;
      finished = true;
      emit(HarnessEvent.Exited({ error }));
      Queue.endUnsafe(events);
    };

    let windowsRead = 0;

    /** The Models' context windows, for `ContextUsed`; a report before they arrive has none. */
    const readWindows = Effect.suspend(() => {
      windowsRead = Date.now();

      return readModels(client, cwd).pipe(
        Effect.map((models) => translator.context.setWindows(models)),
        Effect.ignore,
        Effect.forkIn(scope)
      );
    });

    /** After a Turn OpenCode's allowance may have moved; a Model listed late gets its window. */
    const afterEvent = Effect.suspend(() => {
      const windows =
        translator.context.missingWindow() && Date.now() - windowsRead >= WINDOWS_RETRY_MS
          ? readWindows
          : Effect.void;

      if (!turnEnded) return windows;
      turnEnded = false;

      return Effect.andThen(windows, Effect.forkIn(limits.afterTurn, scope));
    });

    yield* client.events(abort.signal, translator.concerns).pipe(
      Stream.runForEach((payload) =>
        Effect.sync(() => translator.handle(payload)).pipe(
          Effect.flatMap((remembered) =>
            remembered === undefined ? Effect.void : replyRemembered(client, translator, remembered)
          ),
          Effect.andThen(afterEvent),
          Effect.andThen(Deferred.succeed(connected, undefined))
        )
      ),
      Effect.match({
        onFailure: (error) => finish(closing ? null : error.message),
        onSuccess: () => finish(closing ? null : "the OpenCode server closed the connection"),
      }),
      Effect.forkScoped
    );

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closing = true;
        finish(null);
        abort.abort();
      })
    );

    yield* Deferred.await(connected).pipe(
      Effect.timeoutOrElse({
        duration: CONNECT_TIMEOUT,
        orElse: () => Effect.fail(opencodeError("OpenCode's event stream didn't connect")),
      })
    );

    const tools = yield* sessionTools(
      { client, cwd, servers: deps, callers: translator.sessionIds },
      options
    );

    browser.action = tools.browserAction;
    const rules = () => [...permissions.ruleset, ...tools.rules(mode)];

    const opened = yield* createOrResume({
      client,
      cwd,
      options,
      rules: rules(),
      agent: permissions.agent,
    });

    const sessionId = opened.id;
    const sessionPath = `/api/session/${encodeURIComponent(sessionId)}`;
    let model = opened.model;
    translator.setSessionId(sessionId);
    emit(HarnessEvent.CursorAssigned({ cursor: sessionId }));

    if (options.resumeCursor !== null) yield* catchUp(client, sessionPath, translator, browser);

    // What Polaris tells the model, kept on the session: OpenCode takes no per-prompt system text.
    yield* client
      .send(
        "PUT",
        `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/${INSTRUCTIONS_KEY}`,
        {
          value: [polarisInstructions(options), tools.instructions]
            .filter((text) => text !== null && text !== "")
            .join("\n\n"),
        } satisfies P.InstructionEntryBody
      )
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `session ${options.sessionId}: no Polaris instructions: ${error.message}`
          )
        )
      );

    yield* readWindows;
    yield* Effect.forkScoped(limits.atOpen);

    /** The Turn's Model, set on the session when it differs from the one it runs on. */
    const useModel = (input: Pick<TurnInput, "model" | "effort">) =>
      Effect.gen(function* () {
        const wanted = yield* modelOf(input.model, input.effort);

        if (wanted === null || sameModel(model, wanted)) return;
        yield* client.send("POST", `${sessionPath}/model`, {
          model: wanted,
        } satisfies P.SwitchModelBody);
        model = wanted;
      });

    const prompt = (body: P.PromptBody, id = newInboxId()) => {
      translator.sending(id);

      return client.send("POST", `${sessionPath}/prompt`, { ...body, id }).pipe(Effect.asVoid);
    };

    /** What the Turn's prompt sends: `/compact`, one of OpenCode's commands, a Skill, or the text. */
    const dispatch = (input: TurnInput) =>
      Effect.gen(function* () {
        if (isCompact(input.prompt))
          return yield* client.send("POST", `${sessionPath}/compact`, {} satisfies P.CompactBody);

        const call = input.prompt.trimStart().startsWith("/")
          ? slashCommandOf(
              input.prompt,
              yield* readCommands(client, cwd).pipe(Effect.mapError(unsubmitted))
            )
          : null;

        if (call?.type === "command")
          return yield* client.send("POST", `${sessionPath}/command`, {
            name: call.name,
            text: call.text,
          } satisfies P.CommandBody);

        const body = promptInput(call === null ? input.prompt : call.text, input.attachments, {
          cwd,
          kindOf: pathKind,
        });

        return yield* prompt(call === null ? body : { ...body, skills: [{ id: call.id }] });
      });

    const sendTurn = (input: TurnInput) =>
      Effect.gen(function* () {
        if (translator.turn() !== null)
          return yield* unsubmitted(
            opencodeError("A Turn is already in progress; steer or interrupt it")
          );
        yield* useModel(input).pipe(Effect.mapError(unsubmitted));
        translator.beginLocalTurn({ id: input.turnId });
        yield* dispatch(input).pipe(
          Effect.tapError(() => Effect.sync(() => translator.abandonLocalTurn(input.turnId)))
        );
      });

    /** It shows in the Turn once OpenCode delivers it from the inbox (`steers.ts`). */
    const steer = (text: string, attachments: ReadonlyArray<Attachment> = [], steerId?: string) =>
      Effect.gen(function* () {
        const active = translator.turn();

        if (active === null) return yield* opencodeError("No Turn is in progress to steer");
        const id = newInboxId();
        steers.sent(id, { turnId: active.id, text, attachments, steerId, sentAt: clock.mark() });
        yield* prompt({ ...promptInput(text, attachments), delivery: "steer" }, id).pipe(
          Effect.tapError(() => Effect.sync(() => steers.unsent(id)))
        );
      });

    const recallSteer = recallFrom(steers, (inboxId) =>
      client.send("DELETE", `${sessionPath}/inbox/${encodeURIComponent(inboxId)}`)
    );

    const respond = (requestId: RequestId, decision: ApprovalDecision) =>
      Effect.gen(function* () {
        const request = translator.takeRequest(requestId);

        if (request === null)
          return yield* opencodeError(
            `No open OpenCode request ${requestId}; it may have been resolved`
          );
        const asker = `/api/session/${encodeURIComponent(request.sessionId)}`;
        const id = encodeURIComponent(request.openId);

        if (request.type === "permission") {
          if (request.browser === null) {
            yield* client.send("POST", `${asker}/permission/${id}/reply`, {
              decision: "reject",
              message:
                "The browser tool or its input could not be recovered. Issue the call again.",
            } satisfies P.PermissionReplyBody);

            return;
          }

          yield* client.send(
            "POST",
            `${asker}/permission/${id}/reply`,
            permissionReply(
              request.browser === undefined
                ? decision
                : browser.approvals.once(request.browser, decision)
            )
          );

          return;
        }

        const reply = formReply(request.form, decision);
        yield* reply === null
          ? client.send("DELETE", `${asker}/form/${id}`)
          : client.send("POST", `${asker}/form/${id}/reply`, reply);
      });

    const session: HarnessSession = {
      events: Stream.fromQueue(events),
      sendTurn,
      steer,
      recallSteer,
      interrupt: Effect.suspend(() =>
        translator.turn() === null
          ? Effect.void
          : client.send("POST", `${sessionPath}/interrupt`).pipe(Effect.asVoid)
      ),
      // The server stops with its last lease; under other leases it would keep running the Turn.
      ownerExit: () => handle.ownerExit,
      closeIfExclusive: handle.closeIfExclusive,
      restartServer: () => handle.restartServer,
      respond,
      setPermissionMode: (next) =>
        Effect.gen(function* () {
          const before = permissions.agent;
          permissions = permissionsFor(permissions, next);
          mode = next;
          yield* client.send("PATCH", sessionPath, {
            permissions: rules(),
          } satisfies P.SessionUpdateBody);

          if (agentFor(next) !== before)
            yield* client.send("POST", `${sessionPath}/agent`, {
              agent: permissions.agent,
            } satisfies P.SwitchAgentBody);
        }),
      terminalCommand: Effect.succeed(
        attachCommand({
          opencodePath: handle.opencodePath,
          passwordFile: deps.server.passwordFile,
          url: handle.url,
          sessionId,
          cwd,
        })
      ),
    };

    return session;
  });
