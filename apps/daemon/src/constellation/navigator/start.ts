import {
  AgentSession,
  Constellation,
  type ConstellationCommand,
  ConstellationEvent,
  type ConstellationId,
  ConstellationSettings,
  DomainEvent,
  type EventEnvelope,
  type HarnessSelection,
  SessionId,
  Starter,
  TurnId,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import type {
  ConstellationBinding,
  ConstellationContext,
} from "../../engine/constellation.inputs.ts";
import { admitAttributedText } from "../../store/attributedText.ts";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import type { ConstellationDecision } from "../../engine/constellation.ts";
import { decideSession } from "../../engine/session.ts";
import { pickCelestial } from "../../store/celestial.ts";
import { foldConstellation } from "../../store/constellation.ts";
import { foldSession, type ReadModel } from "../../store/model.ts";
import { constellationRoleFinding, finding, GraphDecision, refusal } from "../decision.ts";
import type { DeliverySessionEffects } from "../delivery/inputs.ts";
import { newTurn } from "../delivery/turns.ts";
import { daybreakFinding, normalizedPick, requestedHarness } from "../daybreak.ts";
import { plan } from "../plan.ts";
import { driverCapabilities } from "../../harness/capabilities.ts";
import { defaultLeadBrief, NAVIGATED_LEAD_QUESTIONS } from "./brief.ts";

type Plan = Extract<ConstellationCommand, { _tag: "Plan" }>;

export type NavigatorStart = Plan & { readonly start: NonNullable<Plan["start"]> };

/** A Plan start with the Navigator toggle on (ADR 0124); `on` is read as the start is prepared. */
export const navigatorStarts = (
  command: ConstellationCommand,
  on: boolean
): command is NavigatorStart =>
  on && Predicate.isTagged(command, "Plan") && command.start !== undefined;

/** The graph records the toggle it started under, whichever of the start or the Host set it. */
const withNavigator = (settings: ConstellationSettings) =>
  settings.navigator === true
    ? settings
    : Schema.decodeSync(ConstellationSettings)({
        ...Schema.encodeSync(ConstellationSettings)(settings),
        navigator: true,
      });

/** The Lead a Navigator's start creates: one per Constellation, so a replay names the same one. */
export const navigatorLeadId = (id: ConstellationId) => SessionId.make(`${id}:lead`);

/** The Navigator keeps its Session; the new Lead shares its checkout and permission ceiling. */
const leadSession = (
  model: ReadModel,
  command: NavigatorStart,
  navigator: AgentSession,
  at: string,
  selection: HarnessSelection | null
) => {
  const id = navigatorLeadId(command.constellationId);
  const harness = requestedHarness(selection) ?? navigator.harness;

  const selectedModel =
    selection?.model ?? (harness === navigator.harness ? navigator.model : null);

  const sameModel = harness === navigator.harness && selectedModel === navigator.model;

  return new AgentSession({
    starter: Starter.cases.AgentSession.make({ sessionId: navigator.id }),
    id,
    workspaceId: navigator.workspaceId,
    harness,
    ...normalizedPick({
      model: selectedModel,
      daybreak:
        selection?.daybreak ?? (selection?.model === undefined && sameModel && navigator.daybreak),
    }),
    effort: selection?.effort ?? (sameModel ? navigator.effort : null),
    serviceTier:
      selection?.serviceTier === undefined
        ? sameModel
          ? (navigator.serviceTier ?? null)
          : null
        : selection.serviceTier,
    title: `${command.start.name} · Lead`,
    cwd: navigator.cwd,
    worktreeId: navigator.worktreeId,
    state: "dormant",
    permissionMode: navigator.permissionMode,
    celestial: pickCelestial(model.sessions.values(), { id, workspaceId: navigator.workspaceId }),
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: at,
    updatedAt: at,
  });
};

/**
 * One atomic decision: the Constellation with a new Lead, the caller attached as its Navigator,
 * the Lead's session and its first Turn. Plan start has validated the caller's Harness.
 */
export const decideNavigatorStart = (
  model: ReadModel,
  command: NavigatorStart,
  ctx: ConstellationContext,
  selection: HarnessSelection | null = null
): ConstellationDecision => {
  const navigator = model.sessions.get(command.start.leadSessionId)?.session;

  if (navigator === undefined) return leadRefused();

  const leadId = navigatorLeadId(command.constellationId);

  const started = ConstellationEvent.cases.ConstellationStarted.make({
    constellationId: command.constellationId,
    revision: 0,
    constellation: new Constellation({
      id: command.constellationId,
      workspaceId: command.start.workspaceId,
      hostId: ctx.hostId,
      leadSessionId: leadId,
      leadBranch: ctx.leadBranch,
      name: command.start.name,
      state: "planning",
      revision: 0,
      settings: withNavigator(command.start.settings ?? ctx.defaults),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
    }),
  });

  const record = foldConstellation(undefined, started, ctx.now);

  if (record === undefined) return leadRefused();

  const d = new GraphDecision(record, ctx);
  d.events.push(started);
  const kickoffTurnId = TurnId.make(`${leadId}:brief`);
  d.emit(
    ConstellationEvent.cases.NavigatorAttached.make({
      ...d.fields(),
      sessionId: navigator.id,
      kickoffTurnId,
    })
  );
  plan(d, command);

  if (d.findings.length > 0) return { events: [], rejection: refusal(undefined, d.findings) };

  const session = leadSession(model, command, navigator, ctx.now, selection);
  const role = daybreakFinding(session) ?? constellationRoleFinding(session.harness, "Lead");
  const mode = driverCapabilities(session.harness).refusedModes?.[session.permissionMode];

  if (role !== null) return { events: [], rejection: refusal(undefined, [role]) };

  if (mode !== undefined)
    return {
      events: [],
      rejection: refusal(undefined, [
        finding(
          "E-HARNESS-PERMISSIONS",
          mode,
          "Choose a navigator lead harness that supports this permission mode."
        ),
      ]),
    };
  const fork = decideSession(undefined, { type: "session.fork", session });
  const fresh = foldSession(leadId, undefined, fork.events, ctx.now);

  if (model.sessions.has(leadId) || fork.rejection !== null || fresh === undefined)
    return leadRefused();

  const turn = newTurn(
    fresh.session,
    command.start.brief === undefined || command.start.brief === null
      ? defaultLeadBrief(command.start.name, navigator)
      : `${NAVIGATED_LEAD_QUESTIONS}\n\n${command.start.brief}`,
    ctx.now,
    kickoffTurnId
  );

  const first = decideSession(fresh, { type: "turn.send", turn });

  if (first.rejection !== null) return leadRefused();

  return {
    events: [
      ...fork.events,
      ...first.events,
      ...d.events,
      ...command.resources.map((resource) => DomainEvent.cases.ResourceDeclared.make({ resource })),
    ],
    rejection: null,
  };
};

const leadRefusal = () =>
  refusal(undefined, [
    finding(
      "E-LEAD",
      "The Navigator's Lead session could not be started",
      "Start the Constellation again from a live session in this workspace."
    ),
  ]);

const leadRefused = (): ConstellationDecision => ({ events: [], rejection: leadRefusal() });

/** Admit command-authored text and the stored title that only the default brief copies. */
export const admitNavigatorStart = (
  binding: ConstellationBinding,
  command: NavigatorStart,
  navigatorTitle: string
) => {
  const { name, brief, leadSessionId } = command.start;
  const hasCommandText = name.trim() !== "" || (brief?.trim() ?? "") !== "";

  const commandAuthor =
    binding.kind === "session" && hasCommandText ? binding.sessionId : undefined;

  const titleSource =
    brief === undefined && navigatorTitle.trim() !== "" ? leadSessionId : undefined;

  // A session Start's authenticated caller is the Navigator, so both sources name the same session.
  const source = commandAuthor ?? titleSource;

  if (source === undefined) return undefined;

  return Effect.fnUntraced(function* (protect: ProtectTransfer) {
    const admitted = yield* admitAttributedText(
      [source],
      navigatorLeadId(command.constellationId),
      protect,
      true
    );

    if (!admitted) return yield* leadRefusal();
  });
};

/** Run the new Lead's first Turn once its commit is durable; a replayed command starts nothing. */
export const runLeadBrief = (
  effects: Option.Option<DeliverySessionEffects>,
  command: NavigatorStart,
  envelopes: ReadonlyArray<EventEnvelope>
) => {
  const leadId = navigatorLeadId(command.constellationId);

  const turn = envelopes
    .map((e) => e.event)
    .find((e) => Predicate.isTagged(e, "TurnStarted") && e.turn.sessionId === leadId);

  return Option.isSome(effects) && turn !== undefined && Predicate.isTagged(turn, "TurnStarted")
    ? effects.value.runTurn(turn.turn, turn.turn.prompt)
    : Effect.void;
};
