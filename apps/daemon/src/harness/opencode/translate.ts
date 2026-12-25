/**
 * Turns `/api/event` payloads into `HarnessEvent`s for one OpenCode session and its
 * child sessions, and keeps what that needs: the Turn in flight, the tool calls still
 * running and the open approvals.
 *
 * OpenCode has no Turn id. A Turn is one run of the session's agent, from
 * `session.execution.started` to the `succeeded`, `failed` or `interrupted` that ends it;
 * a message sent while it runs (Polaris's `steer`, or one typed in the TUI) joins it.
 */
import { RequestId, TurnId, TurnItem, TurnTrigger } from "@polaris/protocol";
import {
  browserIdentity,
  type BrowserIdentity,
  BrowserApprovals,
} from "../../cli/mcpGateway/browserIdentity.ts";
import { sessionDirectories } from "../commandNotes.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { steerItem } from "../userMessage.ts";
import { OpenCodeContext } from "./context.ts";
import {
  failureStatus,
  isBrowserAction,
  formPrompt,
  permissionPrompt,
  type ToolCall,
  toolItem,
} from "./mapping.ts";
import type { InboxWatcher } from "./steers.ts";
import * as P from "./protocol.ts";
import { ContentStreams, type Stream } from "./streams.ts";
import { OpenCodeSubagents, type SubagentScope } from "./subagents.ts";
import { OpenCodePlans, TODOWRITE } from "./todos.ts";

const decodeEnvelope = P.decoder(P.Envelope);

const decodeSession = P.decoder(P.SessionEvent);

const decodeCreated = P.decoder(P.SessionCreated);

const decodeRenamed = P.decoder(P.SessionRenamed);

const decodeEnqueued = P.decoder(P.InboxEnqueued);

const decodeInboxPayload = P.decoder(P.InboxPayload);

const decodeSettled = P.decoder(P.InboxSettled);

const decodeReport = P.decoder(P.SubagentReport);

const decodeFailed = P.decoder(P.ExecutionFailed);

const decodeStepStarted = P.decoder(P.StepStarted);

const decodeStepEnded = P.decoder(P.StepEnded);

const decodeContentStarted = P.decoder(P.ContentStarted);

const decodeContentDelta = P.decoder(P.ContentDelta);

const decodeContentEnded = P.decoder(P.ContentEnded);

const decodeToolInputStarted = P.decoder(P.ToolInputStarted);

const decodeToolCalled = P.decoder(P.ToolCalled);

const decodeToolProgress = P.decoder(P.ToolProgress);

const decodeToolSuccess = P.decoder(P.ToolSuccess);

const decodeToolFailed = P.decoder(P.ToolFailed);

const decodeCompactionEnded = P.decoder(P.CompactionEnded);

const decodePermission = P.decoder(P.PermissionRequest);

const decodePermissionReplied = P.decoder(P.PermissionReplied);

const decodeFormCreated = P.decoder(P.FormCreated);

const decodeFormSettled = P.decoder(P.FormSettled);

const decodeSubagentInput = P.decoder(P.SubagentInput);

/** Hoisted: the taggedEnum accessor builds a new constructor on every property read. */
const { ItemDelta } = HarnessEvent;

export interface ActiveTurn {
  readonly id: TurnId;
  /** `TurnStarted` has gone out (Turns Polaris sends are announced by the engine). */
  announced: boolean;
  /** OpenCode's agent runs it; a Turn Polaris sent begins at `session.execution.started`. */
  begun: boolean;
}

/** An approval OpenCode waits on, and the session (ours or a child's) that asked. */
export type OpenRequest =
  | {
      readonly type: "permission";
      readonly browser: BrowserIdentity | null | undefined;
      readonly openId: string;
      readonly sessionId: string;
    }
  | {
      readonly type: "form";
      readonly openId: string;
      readonly sessionId: string;
      readonly form: P.FormInfo;
    };

export interface Translator {
  /** Returns only a permission to answer once for a remembered Browser action. */
  readonly handle: (payload: P.Payload) => P.PermissionRequest | undefined;
  /** Whether an event's text names this session or a child of it, before it is parsed. */
  readonly concerns: (raw: string) => boolean;
  readonly setSessionId: (sessionId: string) => void;
  /** This session's id and its children's: whose tool calls may use its Daemon tools. */
  readonly sessionIds: () => ReadonlyArray<string>;
  readonly turn: () => ActiveTurn | null;
  /** A Turn Polaris is about to send; it begins when OpenCode's agent starts running. */
  readonly beginLocalTurn: (turn: Pick<ActiveTurn, "id">) => void;
  readonly abandonLocalTurn: (turnId: TurnId) => void;
  /** OpenCode was already running when Polaris attached (a Turn started in the terminal). */
  readonly adoptRunningTurn: () => void;
  /** An inbox item Polaris is about to send, so its `enqueued` event isn't read as the TUI's. */
  readonly sending: (inboxId: string) => void;
  readonly openPermission: (request: P.PermissionRequest, recovered?: P.Metadata) => void;
  readonly openForm: (form: P.FormInfo) => void;
  /** Takes an open request to answer it; its later `replied` event is then not a withdrawal. */
  readonly takeRequest: (requestId: RequestId) => OpenRequest | null;
  /** The context window's use, reported as `ContextUsed`. */
  readonly context: OpenCodeContext;
}

const newTurnId = () => TurnId.make(crypto.randomUUID());

const newRequestId = () => RequestId.make(crypto.randomUUID());

/** Whose event it is: the session's own, or one of its Subagents'. */
type Scope = { readonly own: true } | (SubagentScope & { readonly own: false });

const OWN: Scope = { own: true };

type Ending = "completed" | "failed" | "interrupted";

interface OpenCall {
  readonly messageId: string;
  name: string;
  input: P.Metadata;
  metadata: P.Metadata;
  /** Its `ItemUpdated` has gone out, so the Turn's end must complete it. */
  shown: boolean;
}

export interface BrowserPolicy {
  action: string | null;
  readonly approvals: BrowserApprovals;
}

export const translatorFor = (
  cwd: string,
  emit: (event: HarnessEvent) => void,
  initialSessionId: string | null,
  /** Without one, nothing is remembered: every Browser call asks. */
  browser: BrowserPolicy = { action: null, approvals: new BrowserApprovals() },
  inbox?: InboxWatcher
): Translator => {
  let sessionId = initialSessionId;
  let turn: ActiveTurn | null = null;
  let errors = 0;
  /** What the next run nobody sent from here was started by: a typed prompt, or a Subagent's report. */
  let next: { readonly prompt: string | null; readonly report: string | null } | null = null;
  const sent = new Set<string>();
  const calls = new Map<string, OpenCall>();
  /** Items completed in this Agent Session, by session and item id: a replay must not reopen them. */
  const done = new Set<string>();
  /** Each session's `subagent` calls whose child session hasn't appeared yet, oldest first. */
  const spawning = new Map<string, Array<string>>();
  const reasoningStarted = new Map<string, number>();
  const streams = new ContentStreams();
  const pending = new Map<RequestId, OpenRequest>();
  const directories = sessionDirectories(cwd);
  const byOpenId = new Map<string, RequestId>();
  const context = new OpenCodeContext();
  const subagents = new OpenCodeSubagents();
  const plans = new OpenCodePlans();

  const scopeOf = (id: string): Scope | null => {
    if (sessionId === null) return null;

    if (id === sessionId) return OWN;
    const scope = subagents.scopeOf(id);

    return scope === undefined ? null : { ...scope, own: false };
  };

  const newTurn = (): ActiveTurn => ({
    id: newTurnId(),
    announced: false,
    begun: true,
  });

  const announce = (active: ActiveTurn, prompt: string | null) => {
    active.announced = true;
    const report = next?.report ?? null;
    next = null;

    if (report === null) {
      emit(HarnessEvent.TurnStarted({ turnId: active.id, prompt }));

      return;
    }

    const { tasks, changed } = subagents.takeReport(report);
    emit(changed);
    emit(
      HarnessEvent.TurnStarted({
        turnId: active.id,
        prompt: null,
        trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks }),
      })
    );
  };

  /** The Turn an event of ours belongs to, starting (and announcing) a foreign one if none is in flight. */
  const current = (): ActiveTurn => {
    turn ??= newTurn();

    if (!turn.announced) announce(turn, next?.prompt ?? null);

    return turn;
  };

  const turnOf = (scope: Scope) => (scope.own ? current().id : scope.turnId);

  const asking = (scope: Scope) => (scope.own ? {} : { subagentId: scope.subagentId });

  const completed = (scope: Scope, item: TurnItem) =>
    emit(HarnessEvent.ItemCompleted({ turnId: turnOf(scope), item, ...asking(scope) }));

  const callKey = (id: string, callId: string) => `${id}:${callId}`;

  /** Completed in any Turn of this session: OpenCode may replay any of it. */
  const isDone = (key: string) => done.has(key);

  /** Completes an item once per session; false when it was already completed. */
  const completeOnce = (scope: Scope, sessionID: string, item: TurnItem) => {
    const key = callKey(sessionID, item.id);

    if (isDone(key)) return false;
    done.add(key);
    completed(scope, item);

    return true;
  };

  const toolCall = (callId: string, call: OpenCall, rest: Pick<ToolCall, "status" | "output">) =>
    toolItem(
      { id: callId, name: call.name, input: call.input, metadata: call.metadata, ...rest },
      cwd
    );

  /** A run's end leaves no tool call or streamed item open: OpenCode sends nothing more for them. */
  const closeOpen = (scope: Scope, id: string) => {
    for (const [key, call] of calls) {
      if (!key.startsWith(`${id}:`)) continue;
      calls.delete(key);
      const callId = key.slice(id.length + 1);

      if (call.shown)
        completeOnce(scope, id, toolCall(callId, call, { status: "failed", output: null }));
    }

    for (const stream of streams.take(id)) completeOnce(scope, id, streamItem(stream));
  };

  /** Requests a session's run left open are gone with it: OpenCode says nothing of them. */
  const withdrawFor = (id: string) => {
    for (const [requestId, request] of pending) {
      if (request.sessionId !== id) continue;
      pending.delete(requestId);
      byOpenId.delete(request.openId);
      emit(HarnessEvent.ApprovalWithdrawn({ requestId }));
    }
  };

  /** An item the run ended while it streamed, with the text it got to. */
  const streamItem = ({ itemId, kind, text }: Stream): TurnItem => {
    if (kind === "text") return TurnItem.cases.AssistantMessage.make({ id: itemId, text });
    const startedAt = reasoningStarted.get(itemId) ?? Date.now();
    reasoningStarted.delete(itemId);

    return TurnItem.cases.Reasoning.make({
      id: itemId,
      text,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date().toISOString(),
    });
  };

  const end = (status: Ending, error: string | null) => {
    const active = turn;

    if (active === null || !active.begun || sessionId === null) return;
    withdrawFor(sessionId);

    if (!active.announced) announce(active, null);
    closeOpen(OWN, sessionId);
    turn = null;
    const plan = plans.take(active.id);

    if (plan !== undefined) emit(HarnessEvent.ItemCompleted({ turnId: active.id, item: plan }));

    if (error !== null)
      emit(
        HarnessEvent.ItemCompleted({
          turnId: active.id,
          item: TurnItem.cases.Error.make({ id: `${active.id}:error:${++errors}`, message: error }),
        })
      );
    emit(HarnessEvent.TurnEnded({ turnId: active.id, status, error }));
  };

  const ended = (id: string, status: Ending, error: string | null) => {
    const scope = scopeOf(id);

    if (scope === null) return;

    if (scope.own) end(status, error);
    else {
      withdrawFor(id);
      closeOpen(scope, id);
      const plan = plans.take(scope.subagentId);

      if (plan !== undefined) completed(scope, plan);

      for (const event of subagents.ended(id, status)) emit(event);
    }
  };

  const onStarted = () => {
    if (turn === null) {
      turn = newTurn();
      announce(turn, next?.prompt ?? null);
    } else {
      turn.begun = true;
      next = null;
    }
  };

  /** A message in our inbox Polaris didn't send: typed in the TUI, or a Subagent's report. */
  const onEnqueued = (p: typeof P.InboxEnqueued.Type) => {
    if (sent.delete(p.inboxID)) return;
    const payload = decodeInboxPayload(p.item.payload);
    const text = payload?.text ?? null;

    if (p.item.type === "synthetic") {
      const report = decodeReport(payload?.metadata);

      if (report !== null) next = { prompt: null, report: report.childID };

      return;
    }

    // A command of ours enqueues its expanded text under an id OpenCode chose.
    const awaited = turn !== null && !turn.begun;

    if (p.item.type !== "user" || text === null || awaited) return;

    if (turn?.begun === true)
      emit(HarnessEvent.ItemCompleted({ turnId: turn.id, item: steerItem(p.inboxID, text) }));
    else next = { prompt: text, report: null };
  };

  const onToolCalled = (scope: Scope, p: typeof P.ToolCalled.Type) => {
    const call = calls.get(callKey(p.sessionID, p.id));

    if (call === undefined || call.messageId !== p.assistantMessageID) return;
    call.input = p.input;

    // OpenCode's to-do tool updates the Plan only after it succeeds, without a tool row.
    if (call.name === TODOWRITE) return;

    if (call.name === "subagent" && !call.shown)
      spawning.set(p.sessionID, [...(spawning.get(p.sessionID) ?? []), p.id]);
    call.shown = true;
    emit(
      HarnessEvent.ItemUpdated({
        turnId: turnOf(scope),
        item: toolCall(p.id, call, { status: "running", output: null }),
        ...asking(scope),
      })
    );
  };

  const onToolEnded = (
    scope: Scope,
    p: {
      readonly sessionID: string;
      readonly id: string;
      readonly metadata?: OpenCall["metadata"] | undefined;
    },
    rest: Pick<ToolCall, "status" | "output">
  ) => {
    const key = callKey(p.sessionID, p.id);
    const call = calls.get(key);

    if (call === undefined) return;
    calls.delete(key);

    if (call.name === TODOWRITE) {
      // It shows no item of its own, but a replay of it must not set the Plan again.
      done.add(key);

      if (rest.status !== "completed") return;
      const turnId = turnOf(scope);
      const plan = plans.set(scope.own ? turnId : scope.subagentId, call.input);

      if (plan !== null) emit(HarnessEvent.ItemUpdated({ turnId, item: plan, ...asking(scope) }));

      return;
    }

    call.metadata = { ...call.metadata, ...p.metadata };
    completeOnce(scope, p.sessionID, toolCall(p.id, call, rest));
  };

  const onChildCreated = (p: typeof P.SessionCreated.Type) => {
    const parent = p.parentID === undefined ? null : scopeOf(p.parentID);

    if (parent === null || p.parentID === undefined) return;
    const parentItemId = spawning.get(p.parentID)?.shift() ?? null;

    const asked =
      parentItemId === null
        ? null
        : decodeSubagentInput(calls.get(callKey(p.parentID, parentItemId))?.input);

    const started = subagents.started(p.sessionID, turnOf(parent), parentItemId, {
      title: p.title ?? asked?.description ?? "Subagent",
      agent: p.agent ?? asked?.agent ?? null,
      model: p.model === undefined ? null : `${p.model.providerID}/${p.model.id}`,
    });

    for (const event of started) emit(event);
  };

  const contentId = (p: typeof P.ContentStarted.Type, kind: "text" | "reasoning") =>
    `${p.assistantMessageID}:${kind}:${p.ordinal}`;

  const onReasoningEnded = (scope: Scope, p: typeof P.ContentEnded.Type, at: number) => {
    const id = contentId(p, "reasoning");
    const started = reasoningStarted.get(id) ?? at;
    reasoningStarted.delete(id);
    streams.end(p.sessionID, id);

    if (p.text.trim() === "") return;
    completeOnce(
      scope,
      p.sessionID,
      TurnItem.cases.Reasoning.make({
        id,
        text: p.text,
        startedAt: new Date(started).toISOString(),
        endedAt: new Date(at).toISOString(),
      })
    );
  };

  const onDelta = (scope: Scope, p: typeof P.ContentDelta.Type, kind: "text" | "reasoning") => {
    const itemId = contentId(p, kind);

    if (isDone(callKey(p.sessionID, itemId))) return;
    const text = streams.delta({ sessionId: p.sessionID, itemId, kind }, p.delta);

    if (text !== null)
      emit(ItemDelta({ turnId: turnOf(scope), itemId, field: "text", text, ...asking(scope) }));
  };

  const resolved = (openId: string) => {
    const requestId = byOpenId.get(openId);

    if (requestId === undefined) return;
    byOpenId.delete(openId);

    // Still pending means someone else answered it (the terminal UI), or OpenCode withdrew it.
    if (pending.delete(requestId)) emit(HarnessEvent.ApprovalWithdrawn({ requestId }));
  };

  const open = (
    request: OpenRequest,
    prompt: ReturnType<typeof formPrompt> | ReturnType<typeof permissionPrompt>
  ) => {
    const scope = scopeOf(request.sessionId);

    if (scope === null || byOpenId.has(request.openId)) return;
    const requestId = newRequestId();
    pending.set(requestId, request);
    byOpenId.set(request.openId, requestId);
    emit(
      HarnessEvent.ApprovalRequested({
        turnId: turnOf(scope),
        requestId,
        kind: prompt.kind,
        title: prompt.title,
        detail: prompt.detail,
        commandText: "commandText" in prompt ? prompt.commandText : undefined,
        textWhole: "textWhole" in prompt ? prompt.textWhole : undefined,
        options: "options" in prompt ? prompt.options : [],
        questions: "questions" in prompt ? prompt.questions : [],
        ...asking(scope),
      })
    );
  };

  const openPermission = (request: P.PermissionRequest, manual = false, recovered?: P.Metadata) => {
    if (scopeOf(request.sessionID) === null || byOpenId.has(request.id)) return;
    const source = request.source;

    const call =
      source === undefined ? undefined : calls.get(callKey(request.sessionID, source.id));

    const gateway = request.action === browser.action;

    const input =
      recovered ??
      (call?.name === request.action && call.messageId === source?.messageID
        ? call.input
        : undefined);

    const identity = gateway ? browserIdentity(input) : null;
    const target = gateway || isBrowserAction(request.action) ? identity : undefined;

    if (!manual && browser.approvals.has(identity)) return request;
    open(
      {
        type: "permission",
        openId: request.id,
        sessionId: request.sessionID,
        // On resume, a request can arrive before the socket opens. Never remember the wrapper.
        browser: target,
      },
      target === null
        ? {
            kind: "tool",
            title: "Unresolved browser call",
            detail:
              "The tool or its input is missing. This call will be rejected. The agent must try again.",
          }
        : target === undefined
          ? permissionPrompt(request, { input: input ?? null, directories })
          : {
              kind: "tool",
              title: target.name,
              detail: JSON.stringify(target.input),
              textWhole: true,
            }
    );

    return undefined;
  };

  const openForm = (form: P.FormInfo) =>
    open({ type: "form", openId: form.id, sessionId: form.sessionID, form }, formPrompt(form));

  /** Handlers for events of our session or a child's, given whose it is. */
  const scoped =
    <T extends { readonly sessionID: string }>(
      decode: (data: P.Payload) => T | null,
      handle: (scope: Scope, p: T, at: number) => void
    ) =>
    (data: P.Payload, at: number) => {
      const p = decode(data);
      const scope = p === null ? null : scopeOf(p.sessionID);

      if (p !== null && scope !== null) handle(scope, p, at);
    };

  /** Handlers for events of our own session only. */
  const own = <T extends { readonly sessionID: string }>(
    decode: (data: P.Payload) => T | null,
    handle: (p: T) => void
  ) => scoped(decode, (scope, p) => scope.own && handle(p));

  const handlers = new Map<string, (data: P.Payload, at: number) => void>([
    [
      "session.created",
      (data) => {
        const p = decodeCreated(data);

        if (p !== null) onChildCreated(p);
      },
    ],
    [
      "session.renamed",
      own(decodeRenamed, (p) => emit(HarnessEvent.TitleSuggested({ title: p.title }))),
    ],
    ["session.inbox.enqueued", own(decodeEnqueued, onEnqueued)],
    ["session.inbox.delivered", own(decodeSettled, (p) => inbox?.delivered(p.inboxID))],
    ["session.inbox.cancelled", own(decodeSettled, (p) => inbox?.cancelled(p.inboxID))],
    ["session.execution.started", own(decodeSession, onStarted)],
    [
      "session.execution.succeeded",
      (data) => {
        const p = decodeSession(data);

        if (p !== null) ended(p.sessionID, "completed", null);
      },
    ],
    [
      "session.execution.interrupted",
      (data) => {
        const p = decodeSession(data);

        if (p !== null) ended(p.sessionID, "interrupted", null);
      },
    ],
    [
      "session.execution.failed",
      (data) => {
        const p = decodeFailed(data);

        if (p !== null) ended(p.sessionID, "failed", p.error.message);
      },
    ],
    ["session.step.started", own(decodeStepStarted, (p) => context.stepStarted(p.model))],
    ["session.step.ended", own(decodeStepEnded, (p) => emit(context.stepEnded(p.tokens)))],
    ["session.text.delta", scoped(decodeContentDelta, (scope, p) => onDelta(scope, p, "text"))],
    [
      "session.text.ended",
      scoped(decodeContentEnded, (scope, p) => {
        streams.end(p.sessionID, contentId(p, "text"));

        if (p.text.trim() === "") return;

        const item = TurnItem.cases.AssistantMessage.make({
          id: contentId(p, "text"),
          text: p.text,
        });

        if (completeOnce(scope, p.sessionID, item) && !scope.own)
          subagents.replied(p.sessionID, p.text);
      }),
    ],
    [
      "session.reasoning.started",
      scoped(decodeContentStarted, (_, p, at) => {
        reasoningStarted.set(contentId(p, "reasoning"), at);
      }),
    ],
    [
      "session.reasoning.delta",
      scoped(decodeContentDelta, (scope, p) => onDelta(scope, p, "reasoning")),
    ],
    ["session.reasoning.ended", scoped(decodeContentEnded, onReasoningEnded)],
    [
      "session.tool.input.started",
      scoped(decodeToolInputStarted, (_, p) => {
        const key = callKey(p.sessionID, p.id);

        if (!isDone(key) && !calls.has(key))
          calls.set(key, {
            messageId: p.assistantMessageID,
            name: p.name,
            input: {},
            metadata: {},
            shown: false,
          });
      }),
    ],
    ["session.tool.called", scoped(decodeToolCalled, onToolCalled)],
    [
      "session.tool.progress",
      scoped(decodeToolProgress, (_, p) => {
        const call = calls.get(callKey(p.sessionID, p.id));

        if (call !== undefined) call.metadata = { ...call.metadata, ...p.metadata };
      }),
    ],
    [
      "session.tool.success",
      scoped(decodeToolSuccess, (scope, p) =>
        onToolEnded(scope, p, {
          status: "completed",
          output: p.content.flatMap((c) => (c.text === undefined ? [] : [c.text])).join("\n"),
        })
      ),
    ],
    [
      "session.tool.failed",
      scoped(decodeToolFailed, (scope, p) =>
        onToolEnded(scope, p, { status: failureStatus(p.error.type), output: p.error.message })
      ),
    ],
    ["session.compaction.started", own(decodeSession, () => context.compactionStarted())],
    [
      "session.compaction.ended",
      own(decodeCompactionEnded, (p) => {
        const report = context.compactionEnded(p.reason, p.tokens);

        if (report !== null) emit(report);
      }),
    ],
    [
      "permission.replied",
      (data) => {
        const p = decodePermissionReplied(data);

        if (p !== null && scopeOf(p.sessionID) !== null) resolved(p.requestID);
      },
    ],
    [
      "form.created",
      (data) => {
        const p = decodeFormCreated(data);

        if (p !== null) openForm(p.form);
      },
    ],
    ["form.replied", scoped(decodeFormSettled, (_, p) => resolved(p.id))],
    ["form.cancelled", scoped(decodeFormSettled, (_, p) => resolved(p.id))],
  ]);

  return {
    handle: (payload) => {
      const envelope = decodeEnvelope(payload);

      if (envelope === null) return undefined;

      if (envelope.type === "permission.asked") {
        const p = decodePermission(envelope.data);

        return p === null ? undefined : openPermission(p);
      }

      handlers.get(envelope.type)?.(envelope.data, envelope.created ?? Date.now());

      return undefined;
    },
    concerns: (raw) =>
      sessionId !== null &&
      (raw.includes(sessionId) || subagents.ids().some((id) => raw.includes(id))),
    setSessionId: (id) => {
      sessionId = id;
    },
    sessionIds: () => (sessionId === null ? [] : [sessionId, ...subagents.ids()]),
    turn: () => turn,
    beginLocalTurn: ({ id }) => {
      turn = { id, announced: true, begun: false };
    },
    abandonLocalTurn: (turnId) => {
      if (turn?.id === turnId) turn = null;
    },
    adoptRunningTurn: () => {
      turn ??= newTurn();
    },
    sending: (inboxId) => {
      sent.add(inboxId);
    },
    openPermission: (request, recovered) => openPermission(request, true, recovered),
    openForm,
    context,
    takeRequest: (requestId) => {
      const request = pending.get(requestId);

      if (request === undefined) return null;
      pending.delete(requestId);

      return request;
    },
  };
};
