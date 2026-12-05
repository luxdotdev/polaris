/**
 * The tool call that opens a Secret Request (ENG-1141), found among the session's running items
 * (`ItemUpdated` progress) so the request names it and Clients show its card there.
 */
import type { SubagentId, TurnItem } from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import type { Progress } from "./runtime.ts";

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

/** What the MCP call says about itself: its Harness's id for it, or (OpenCode) the caller. */
export interface AskingCall {
  readonly id: string | null;
  readonly arguments: Schema.Json;
  /** OpenCode's calling session: the Turn's own or a Subagent's (`ai.opencode/sessionID`). */
  readonly caller: string | null;
  /** The session's own OpenCode session (its `harnessCursor`); any other caller is a Subagent. */
  readonly own: string | null;
}

export interface SecretCall {
  readonly callId: string | null;
  readonly subagentId: SubagentId | null;
}

const REQUEST_SECRET = /(?:^|__|\.)request_secret$/;

const asksForSecret = (item: ToolCall) =>
  item.mcp?.tool === "request_secret" || REQUEST_SECRET.test(item.name);

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const isJsonObject = Schema.is(Schema.JsonObject);

/** A JSON value as text with every object's keys sorted, so key order doesn't matter. */
const canonical = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;

  if (!isJsonObject(value)) return JSON.stringify(value);
  const fields = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1));

  return `{${fields.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(",")}}`;
};

/** The first `request_secret` call with these exact arguments not yet taken (Codex, ACP). */
const byArguments = (
  items: ReadonlyArray<Progress>,
  args: Schema.Json,
  taken: ReadonlySet<string>
) => {
  const wanted = canonical(args);

  return items.find(
    ({ item }) =>
      Predicate.isTagged(item, "ToolCall") &&
      !taken.has(item.id) &&
      asksForSecret(item) &&
      Option.exists(decodeJson(item.input), (input) => canonical(input) === wanted)
  );
};

/**
 * OpenCode calls MCP tools from code its `execute` call runs, so the card goes with the latest
 * running `execute` of the caller: the Turn itself, or the Subagent whose session id it is.
 */
const byCaller = (items: ReadonlyArray<Progress>, caller: string, own: string | null) => {
  const scope = caller === own ? null : caller;

  return items.findLast(
    ({ item, subagentId }) =>
      Predicate.isTagged(item, "ToolCall") && item.name === "execute" && subagentId === scope
  );
};

/** The running call that asks: by the Harness's id, else by caller (OpenCode), else by arguments. */
export const findSecretCall = (
  items: ReadonlyMap<string, Progress> | undefined,
  call: AskingCall,
  taken: ReadonlySet<string>
): Progress | undefined => {
  const running = [...(items?.values() ?? [])];

  if (call.id !== null) return running.find(({ item }) => item.id === call.id);

  return call.caller === null
    ? byArguments(running, call.arguments, taken)
    : byCaller(running, call.caller, call.own);
};

const STEP_MS = 50;

const STEPS = 40;

/**
 * Waits up to 2 s for the call's item, which a Harness may report just after the MCP call, and
 * reserves it in `taken` as it finds it, so no other request takes it.
 */
export const secretCall = (
  items: () => ReadonlyMap<string, Progress> | undefined,
  call: AskingCall,
  taken: () => Set<string>
): Effect.Effect<SecretCall> => {
  const look = (left: number): Effect.Effect<SecretCall> =>
    Effect.suspend(() => {
      const reserved = taken();
      const found = findSecretCall(items(), call, reserved);

      if (found !== undefined) {
        reserved.add(found.item.id);

        return Effect.succeed({ callId: found.item.id, subagentId: found.subagentId });
      }

      return left === 0
        ? Effect.succeed({ callId: call.id, subagentId: null })
        : Effect.andThen(Effect.sleep(STEP_MS), look(left - 1));
    });

  return look(STEPS);
};
