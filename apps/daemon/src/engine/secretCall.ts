/**
 * The tool call that opens a Secret Request (ENG-1141), found among the session's running items
 * (`ItemUpdated` progress) so the request names it and Clients show its card there.
 */
import type { SubagentId, TurnItem } from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import type { Progress } from "./runtime.ts";

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

/** What the MCP call says about itself: the Harness's id for it, when it gives one. */
export interface AskingCall {
  readonly id: string | null;
  readonly arguments: Schema.Json;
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

/**
 * The running call that asks: the one with the Harness's id, else the first `request_secret` call
 * with these exact arguments that no other open request has taken.
 */
export const findSecretCall = (
  items: ReadonlyMap<string, Progress> | undefined,
  call: AskingCall,
  taken: ReadonlySet<string>
): Progress | undefined => {
  const wanted = canonical(call.arguments);

  for (const progress of items?.values() ?? []) {
    const { item } = progress;

    if (!Predicate.isTagged(item, "ToolCall") || taken.has(item.id)) continue;

    if (
      call.id === null
        ? asksForSecret(item) &&
          Option.exists(decodeJson(item.input), (input) => canonical(input) === wanted)
        : item.id === call.id
    )
      return progress;
  }

  return undefined;
};

const STEP_MS = 50;

const STEPS = 40;

/** Waits up to 2 s for the call's item, which a Harness may report just after the MCP call. */
export const secretCall = (
  items: () => ReadonlyMap<string, Progress> | undefined,
  call: AskingCall,
  taken: () => ReadonlySet<string>
): Effect.Effect<SecretCall> => {
  const look = (left: number): Effect.Effect<SecretCall> =>
    Effect.suspend(() => {
      const found = findSecretCall(items(), call, taken());

      if (found !== undefined)
        return Effect.succeed({ callId: found.item.id, subagentId: found.subagentId });

      return left === 0
        ? Effect.succeed({ callId: call.id, subagentId: null })
        : Effect.andThen(Effect.sleep(STEP_MS), look(left - 1));
    });

  return look(STEPS);
};
