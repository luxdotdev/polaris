/**
 * Verifies that `vulnerability_dismiss` came from the Lead's own top-level Turn, never from a
 * Harness's own Subagent (ADR 0146, V-358). Harnesses that cannot tell fail closed.
 */
import {
  BOOK_REFUSALS,
  type SessionId,
  type TurnId,
  type TurnItem,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import { workingTurn } from "../store/model.ts";
import type { EngineRuntime, Progress } from "./runtime.ts";

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

/** What the MCP call carries about its caller: Claude's tool-use id, OpenCode's session id, and raw args. */
export interface LeadDismissCall {
  readonly id: string | null;
  readonly arguments: Schema.Json;
  readonly caller: string | null;
}

export type VerifyLeadDismissCall = (
  sessionId: SessionId,
  call: LeadDismissCall
) => Effect.Effect<void, VulnerabilityRefused>;

export interface LeadDismissTiming {
  readonly stepMs?: number;
  readonly steps?: number;
}

const POLARIS_SERVER = /^polaris(?:_\d+)?$/;

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const isJsonObject = Schema.is(Schema.JsonObject);

const canonical = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;

  if (!isJsonObject(value)) return JSON.stringify(value);
  const fields = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1));

  return `{${fields.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(",")}}`;
};

const isPolarisLeadDismiss = (item: TurnItem): item is ToolCall =>
  Predicate.isTagged(item, "ToolCall") &&
  item.mcp !== null &&
  POLARIS_SERVER.test(item.mcp.server) &&
  item.mcp.tool === "vulnerability_dismiss";

const argsMatch = (item: ToolCall, wanted: string) =>
  Option.exists(decodeJson(item.input), (input) => canonical(input) === wanted);

const subagentRefused = () =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.leadOnly,
    message: "A Harness Subagent cannot dismiss a Vulnerability as the Lead",
    fix: "Propose it with vulnerability_record { id, proposeDismissal: { reason, note } }; only the Lead's own top-level Turn or the user decides.",
  });

const unobservedRefused = (harness: string) =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.leadOnly,
    message: `Could not confirm this dismissal came from the Lead's own top-level Turn on ${harness}`,
    fix: "Call vulnerability_dismiss directly from the Lead's own top-level Turn on a supported Harness (Claude Code, Codex, OpenCode), or leave it Open for the user.",
  });

const unsupportedHarnessRefused = (harness: string) =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.leadOnly,
    message: `Harness "${harness}" cannot distinguish the Lead's own top-level Turn from a Harness Subagent`,
    fix: "Polaris refuses Lead dismissals on Harnesses that cannot prove top-level origin. Leave the record Open for the user.",
  });

/** Fail-closed fallback when no Engine runtime is wired to observe the calling Turn. */
export const refuseUnobservedLeadDismiss: VerifyLeadDismissCall = () =>
  Effect.fail(
    new VulnerabilityRefused({
      code: BOOK_REFUSALS.leadOnly,
      message: "Could not confirm this dismissal came from the Lead's own top-level Turn",
      fix: "Leave the record Open for the user.",
    })
  );

const DEFAULT_STEP_MS = 50;

const DEFAULT_STEPS = 40;

type Probe = "match" | "subagent" | "wrong" | "missing";

const probeClaude = (
  items: ReadonlyMap<string, Progress> | undefined,
  turnId: TurnId,
  callId: string,
  wanted: string,
  taken: Set<string>
): Probe => {
  const found = items?.get(callId);

  if (found === undefined) return "missing";

  if (found.subagentId !== null) return "subagent";

  if (
    found.turnId !== turnId ||
    taken.has(found.item.id) ||
    !isPolarisLeadDismiss(found.item) ||
    !argsMatch(found.item, wanted)
  )
    return "wrong";

  taken.add(found.item.id);

  return "match";
};

const probeCodex = (
  items: ReadonlyMap<string, Progress> | undefined,
  turnId: TurnId,
  wanted: string,
  taken: Set<string>
): Probe => {
  const running = [...(items?.values() ?? [])];

  const topLevel = running.find(
    (entry) =>
      entry.turnId === turnId &&
      entry.subagentId === null &&
      !taken.has(entry.item.id) &&
      isPolarisLeadDismiss(entry.item) &&
      argsMatch(entry.item, wanted)
  );

  if (topLevel !== undefined) {
    taken.add(topLevel.item.id);

    return "match";
  }

  const fromSubagent = running.some(
    (entry) =>
      entry.subagentId !== null && isPolarisLeadDismiss(entry.item) && argsMatch(entry.item, wanted)
  );

  return fromSubagent ? "subagent" : "missing";
};

const waitForProbe = (
  harness: string,
  probe: () => Probe,
  timing: LeadDismissTiming
): Effect.Effect<void, VulnerabilityRefused> => {
  const stepMs = timing.stepMs ?? DEFAULT_STEP_MS;
  const steps = timing.steps ?? DEFAULT_STEPS;

  const look = (left: number): Effect.Effect<void, VulnerabilityRefused> =>
    Effect.suspend(() => {
      const outcome = probe();

      if (outcome === "match") return Effect.void;

      if (outcome === "subagent") return Effect.fail(subagentRefused());

      if (outcome === "wrong" || left === 0) return Effect.fail(unobservedRefused(harness));

      return Effect.andThen(Effect.sleep(stepMs), look(left - 1));
    });

  return look(steps);
};

const verifyOpenCode = (
  turnId: TurnId | null,
  harnessCursor: string | null,
  caller: string | null
): Effect.Effect<void, VulnerabilityRefused> => {
  if (turnId === null || harnessCursor === null || caller === null)
    return Effect.fail(unobservedRefused("opencode"));

  return caller === harnessCursor ? Effect.void : Effect.fail(subagentRefused());
};

/**
 * Verifies a `vulnerability_dismiss` MCP call against `rt`'s live session and item progress.
 * Claude Code, Codex and OpenCode can tell top-level calls from Harness Subagents; every other
 * Harness fails closed with `E-LEAD-ONLY`.
 */
export const leadDismissVerifier = (
  rt: Pick<EngineRuntime["Service"], "store" | "progress">,
  timing: LeadDismissTiming = {}
): VerifyLeadDismissCall => {
  const reserved = new Map<SessionId, Set<string>>();

  const taken = (sessionId: SessionId): Set<string> => {
    const ids = reserved.get(sessionId) ?? new Set<string>();
    const running = rt.progress.get(sessionId);

    for (const id of ids) if (running?.has(id) !== true) ids.delete(id);
    reserved.set(sessionId, ids);

    return ids;
  };

  return (sessionId, call) =>
    Effect.gen(function* () {
      const model = yield* rt.store.model;
      const record = model.sessions.get(sessionId);

      if (record === undefined) return yield* Effect.fail(unobservedRefused("unknown"));

      const harness = record.session.harness;
      const turnId = workingTurn(record)?.id ?? null;

      if (harness === "opencode")
        return yield* verifyOpenCode(turnId, record.session.harnessCursor, call.caller);

      if (harness === "claude") {
        if (turnId === null || call.id === null)
          return yield* Effect.fail(unobservedRefused("claude"));
        const callId = call.id;
        const wanted = canonical(call.arguments);

        return yield* waitForProbe(
          "claude",
          () => probeClaude(rt.progress.get(sessionId), turnId, callId, wanted, taken(sessionId)),
          timing
        );
      }

      if (harness === "codex") {
        if (turnId === null) return yield* Effect.fail(unobservedRefused("codex"));
        const wanted = canonical(call.arguments);

        return yield* waitForProbe(
          "codex",
          () => probeCodex(rt.progress.get(sessionId), turnId, wanted, taken(sessionId)),
          timing
        );
      }

      return yield* Effect.fail(unsupportedHarnessRefused(harness));
    });
};
