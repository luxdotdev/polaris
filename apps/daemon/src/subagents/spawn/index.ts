import {
  Command,
  CommandId,
  ConstellationFinding,
  type ConstellationRejected,
  SessionId,
  SessionPlacement,
  SessionSubagent,
  type AgentSession,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Match, Option, Result, Schema, Semaphore } from "effect";
import type { Dispatch } from "../../engine/dispatch.ts";
import { EventStore } from "../../store/EventStore.ts";
import { workingTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { foregroundResponseOverhead, type SubagentInput } from "../../mcp/tools/subagent.ts";
import { rejection, type McpCallMeta } from "../../mcp/tools/shared.ts";
import { loadSubagentPairing } from "../../engine/sessionGrantPolicy.ts";
import { unconfirmedStop, userStop } from "../stopNotice.ts";
import { awaitForegroundReports } from "../delivery/index.ts";
import type { SubagentRouting } from "./routing.ts";

export const subagentDepth = () =>
  rejection(
    "E-SUBAGENT-DEPTH",
    "A Polaris Subagent can't spawn another Polaris Subagent (depth limit 1).",
    "Continue here or ask your parent to start another Subagent."
  );

const noTurn = () =>
  rejection(
    "E-SUBAGENT-NO-TURN",
    "No active parent Turn can start a Subagent.",
    "Start a Subagent from a running Turn."
  );

const ended = () =>
  rejection(
    "E-SUBAGENT-PARENT-ENDED",
    "This parent session has stopped or been archived.",
    "Continue in an active parent session."
  );

const nameTaken = (name: string) =>
  rejection(
    "E-SUBAGENT-NAME-TAKEN",
    `A Polaris Subagent named "${name}" already exists under this session.`,
    "Send to that name, pick another name, or leave name out."
  );

const childrenOf = (model: ReadModel, parent: SessionId) =>
  [...model.sessions.values()].flatMap(({ session }) => {
    const link = session.subagent;

    return link?.parentSessionId === parent ? [{ session, link }] : [];
  });

const shortName = (model: string) => {
  const key = model.toLowerCase();
  const nick = /\b(sol|astra|daybreak|neon|fable|opus|sonnet|haiku|mythos)\b/.exec(key)?.[1];

  return (
    nick ??
    (key
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 56) ||
      "subagent")
  );
};

const firstFreeName = (base: string, taken: ReadonlySet<string>) => {
  if (!taken.has(base)) return base;
  let n = 2;

  while (taken.has(`${base}-${n}`)) n++;

  return `${base}-${n}`;
};

const digest = (id: CommandId, index: number) =>
  new Bun.CryptoHasher("sha256").update(`${id}:${index}`).digest("hex");

const startIdentity = (id: CommandId, index: number) => {
  const hex = digest(id, index);
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;

  return {
    commandId: CommandId.make(`subagent:${hex}`),
    sessionId: SessionId.make(`session_${uuid}`),
  };
};

const ToolUseId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

const toolUseId = Schema.decodeUnknownOption(ToolUseId);

interface Started {
  readonly name: string;
  readonly sessionId: SessionId;
  readonly stopPending?: boolean;
}

interface StartContext {
  readonly parent: AgentSession;
  readonly parentTurnId: TurnId | undefined;
  readonly parentItemId: string | undefined;
  readonly background: boolean;
  readonly reserved: ReadonlySet<string>;
  readonly callId: CommandId;
}

type Start = Extract<SubagentInput, { start: unknown }>;

type Entry = Start["start"][number];

type Control = Exclude<SubagentInput, Start>;

const daybreakOption = (on: boolean) => (on ? { daybreak: true } : {});

const prepareStart = (
  context: StartContext & { readonly parentTurnId: TurnId },
  entry: Entry,
  model: ReadModel,
  selected: Effect.Success<ReturnType<SubagentRouting["select"]>>,
  id: ReturnType<typeof startIdentity>
) => {
  const taken = new Set(childrenOf(model, context.parent.id).map(({ link }) => link.name));

  if (entry.name !== undefined && taken.has(entry.name)) return Effect.fail(nameTaken(entry.name));

  const name =
    entry.name ??
    firstFreeName(
      selected.daybreak ? "daybreak" : shortName(selected.model.id),
      new Set([...taken, ...context.reserved])
    );

  const placement =
    entry.worktree === true
      ? SessionPlacement.cases.NewWorktree.make({
          branch: `polaris/subagent-${id.sessionId.slice("session_".length)}`,
          baseRef: null,
        })
      : SessionPlacement.cases.InPlace.make({});

  const command = Command.cases.StartSession.make({
    sessionId: id.sessionId,
    workspaceId: context.parent.workspaceId,
    harness: selected.harness,
    placement,
    permissionMode: selected.permissionMode,
    model: selected.model.id,
    effort: selected.effort,
    ...daybreakOption(selected.daybreak),
    prompt: entry.prompt,
    attachments: [],
  });

  const fields = {
    parentSessionId: context.parent.id,
    parentTurnId: context.parentTurnId,
    name,
    background: context.background,
  };

  const link = SessionSubagent.make(
    context.parentItemId === undefined ? fields : { ...fields, parentItemId: context.parentItemId }
  );

  return Effect.succeed({ command, link });
};

const reasonOf = (error: Effect.Error<ReturnType<Dispatch>>) =>
  Match.valueTags(error, {
    CommandRejected: ({ reason }) => reason.slice(0, 500),
    NotFound: ({ what }) => `the ${what} is not available`,
    NotGranted: ({ message }) => message.slice(0, 500),
  });

const startFailed = (entry: Entry, name: string, harness: string, reason: string) =>
  entry.worktree === true && /[Ww]orktree/.test(reason)
    ? rejection(
        "E-SUBAGENT-WORKTREE",
        `Couldn't create a Worktree for ${name}: ${reason}.`,
        "Resolve the Worktree issue or omit worktree to use this checkout."
      )
    : rejection(
        "E-SUBAGENT-START",
        `Couldn't start ${name} on ${harness}: ${reason}.`,
        "Resolve the reported problem and retry only the work that did not start."
      );

const planOne = (route: SubagentRouting["select"]) =>
  Effect.fnUntraced(function* (model: ReadModel, ctx: StartContext, entry: Entry, index: number) {
    const id = startIdentity(ctx.callId, index);
    const existing = model.sessions.get(id.sessionId)?.session.subagent;

    if (existing?.parentSessionId === ctx.parent.id)
      return { id, entry, existing: { name: existing.name, sessionId: id.sessionId } };

    if (ctx.parentTurnId === undefined) return yield* noTurn();
    const selected = yield* route(entry, ctx.parent.permissionMode);

    return { id, entry, selected, parentTurnId: ctx.parentTurnId };
  });

type Plan = Effect.Success<ReturnType<ReturnType<typeof planOne>>>;

const startOne = (store: EventStore["Service"], dispatch: Dispatch) =>
  Effect.fnUntraced(function* (ctx: StartContext, plan: Plan) {
    if (plan.existing !== undefined) return plan.existing;
    const { id, entry, selected, parentTurnId } = plan;
    const model = yield* store.model;
    const prior = model.sessions.get(id.sessionId)?.session.subagent;

    if (prior?.parentSessionId === ctx.parent.id)
      return { name: prior.name, sessionId: id.sessionId };

    const { command, link } = yield* prepareStart(
      { ...ctx, parentTurnId },
      entry,
      model,
      selected,
      id
    );

    yield* dispatch({
      commandId: id.commandId,
      command,
      agentSessionId: ctx.parent.id,
      deviceLabel: "Polaris Subagents",
      subagentAction: { start: link },
    }).pipe(
      Effect.mapError((error) => startFailed(entry, link.name, selected.harness, reasonOf(error)))
    );

    return { name: link.name, sessionId: id.sessionId };
  });

const startAll = (
  plan: ReturnType<typeof planOne>,
  start: ReturnType<typeof startOne>,
  gate: Semaphore.Semaphore
) =>
  Effect.fnUntraced(function* (
    model: ReadModel,
    record: SessionRecord,
    input: Start,
    id: CommandId,
    meta: McpCallMeta
  ) {
    const turn = workingTurn(record);
    const item = toolUseId(meta["claudecode/toolUseId"]);

    const ctx = {
      parent: record.session,
      parentTurnId: turn?.interruptRequestedAt != null ? undefined : turn?.id,
      parentItemId: Option.getOrUndefined(item),
      background: input.background,
      reserved: new Set(input.start.flatMap(({ name }) => (name === undefined ? [] : [name]))),
      callId: id,
    };

    const plans = yield* Effect.forEach(
      input.start,
      (entry, i) => Effect.result(plan(model, ctx, entry, i)),
      { concurrency: 4 }
    );

    const outcomes = yield* gate.withPermit(
      Effect.forEach(
        plans,
        (planned): Effect.Effect<Result.Result<Started, ConstellationRejected>> =>
          Result.isFailure(planned)
            ? Effect.succeed(Result.fail(planned.failure))
            : Effect.result(start(ctx, planned.success))
      )
    );

    const started: Started[] = [];
    const findings: ConstellationFinding[] = [];

    for (const [i, outcome] of outcomes.entries()) {
      if (Result.isSuccess(outcome)) started.push(outcome.success);
      else
        for (const finding of outcome.failure.findings) {
          const label = input.start[i]?.name ?? `Entry ${i + 1}`;
          findings.push(
            new ConstellationFinding({
              code: finding.code,
              fix: finding.fix,
              message: `${label}: ${finding.message.length > 600 ? `${finding.message.slice(0, 599)}…` : finding.message}`,
            })
          );
        }
    }

    return { started, findings };
  });

const controlChild = (
  store: EventStore["Service"],
  dispatch: Dispatch,
  checkFollowUp: SubagentRouting["checkFollowUp"]
) =>
  Effect.fnUntraced(function* (parent: AgentSession, input: Control, commandId: CommandId) {
    const send = "send" in input;
    const name = send ? input.send.to : input.stop.to;
    const model = yield* store.model;
    const children = childrenOf(model, parent.id);
    const child = children.find(({ link }) => link.name === name);

    if (child === undefined)
      return yield* rejection(
        "E-SUBAGENT-NOT-FOUND",
        `No Polaris Subagent named "${name}" under this session. Your Subagents: ${
          children
            .slice(0, 30)
            .map(({ link }) => link.name)
            .join(", ") || "none"
        }.`,
        "Use the exact name from a start result, or start a new Subagent."
      );
    const sessionId = child.session.id;
    const record = model.sessions.get(sessionId);
    const done = yield* store.hasCommandReceipt(commandId).pipe(Effect.orDie);
    const accepted = `The request for ${name} was already accepted; nothing was sent again.`;

    if (child.link.stopPending === true) {
      const notice = `New work for ${name} is capped at ${child.session.permissionMode}. ${unconfirmedStop(name)}`;

      if (done) return `${accepted}\n${notice} ${userStop}`;

      return yield* rejection("E-SUBAGENT-STOP-PENDING", notice, userStop);
    }

    if (done) return accepted;

    if (!send && (record === undefined || workingTurn(record) === undefined))
      return `${name} isn't running.\nUse subagent send to give it more work.`;

    if (send) yield* checkFollowUp(child.session, parent.permissionMode, name);

    const ack = yield* dispatch({
      commandId,
      command: send
        ? Command.cases.SendTurn.make({ sessionId, prompt: input.send.message, attachments: [] })
        : Command.cases.Interrupt.make({ sessionId }),
      agentSessionId: parent.id,
      deviceLabel: "Polaris Subagents",
      subagentAction: { control: true },
    }).pipe(
      Effect.mapError((error) =>
        send
          ? rejection(
              "E-SUBAGENT-SEND",
              `Couldn't send to ${name}: ${reasonOf(error)}.`,
              "Read the Subagent's latest Turn in the parent, then retry if it still needs the message."
            )
          : rejection(
              "E-SUBAGENT-STOP",
              `Couldn't stop ${name}: ${reasonOf(error)}.`,
              "Ask the user to check the Subagent in the Desktop App before retrying."
            )
      )
    );

    if (!send) return `Stopping ${name}.`;

    if (ack.queued === true)
      return `Queued a message for ${name}.\nIt will be delivered at the Subagent's next Turn boundary.`;

    return `Sent to ${name}.\nIts next report will arrive after this Turn ends.`;
  });

export const subagentSessions = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  dispatch: Dispatch,
  routing: SubagentRouting
) {
  const gate = yield* Semaphore.make(1);
  const start = startAll(planOne(routing.select), startOne(store, dispatch), gate);
  const control = controlChild(store, dispatch, routing.checkFollowUp);

  return Effect.fnUntraced(function* (
    caller: SessionId,
    input: SubagentInput,
    id: CommandId,
    meta: McpCallMeta
  ) {
    const model = yield* store.model;
    const record = model.sessions.get(caller);

    if (record === undefined || record.session.state === "archived") return yield* ended();
    const parent = record.session;

    if (parent.subagent !== undefined) return yield* subagentDepth();

    const isPair = yield* loadSubagentPairing;

    if (isPair(model, caller))
      return yield* rejection(
        "E-SUBAGENT-PAIRED-SWEEP",
        "A pair in a running paired Sweep works alone until its review settles.",
        "Continue in this Agent Session until the paired Sweep settles."
      );

    if (!("start" in input)) return yield* control(parent, input, id);

    const outcome = yield* start(model, record, input, id, meta);

    const foreground =
      input.background || outcome.started.length === 0
        ? null
        : yield* awaitForegroundReports(
            parent.id,
            outcome.started,
            undefined,
            foregroundResponseOverhead(outcome.started, outcome.findings)
          ).pipe(
            Effect.provideService(EventStore, store),
            Effect.catchTag("ServiceError", (error) =>
              Effect.logWarning("Couldn't wait for Subagent reports", error).pipe(Effect.as(null))
            )
          );

    if (foreground !== null || outcome.started.length === 0) return { ...outcome, foreground };
    const current = yield* store.model;

    const started = outcome.started.map((child) =>
      current.sessions.get(child.sessionId)?.session.subagent?.stopPending === true
        ? { ...child, stopPending: true }
        : child
    );

    return { ...outcome, started, foreground };
  });
});

export type SubagentSessions = Effect.Success<ReturnType<typeof subagentSessions>>;
