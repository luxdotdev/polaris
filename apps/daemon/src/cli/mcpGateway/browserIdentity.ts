/** Daemon-side identity for the single-action Browser gateway, never loaded by the stdio CLI. */
import { ApprovalDecision, McpTool } from "@polaris/protocol";
import { flow, Option, Schema } from "effect";
import { BROWSER_GATEWAY, parseTarget } from "./file.ts";

const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    calls: Schema.Tuple([
      Schema.Struct({
        tool: Schema.String,
        arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
      }),
    ]),
  })
);

export const browserIdentity = flow(decode, (result) => {
  const entry = Option.getOrNull(result)?.calls[0];

  if (entry === undefined) return null;
  const target = parseTarget(entry.tool);

  if (target?.server !== BROWSER_GATEWAY || !/^[A-Za-z0-9_.-]+$/.test(target.tool)) return null;
  const name = `${target.server}.${target.tool}`;

  return {
    name,
    title: null,
    kind: "mcp" as const,
    mcp: McpTool.make(target),
    input: entry.arguments ?? {},
  };
});

export type BrowserIdentity = NonNullable<ReturnType<typeof browserIdentity>>;

/** A Harness's always-allow would cover its whole gateway. Remember only the resolved target here. */
export class BrowserApprovals {
  private readonly remembered = new Set<string>();
  has(identity: Pick<BrowserIdentity, "name"> | null) {
    return identity !== null && this.remembered.has(identity.name);
  }
  once(identity: Pick<BrowserIdentity, "name"> | null, decision: ApprovalDecision) {
    if (!ApprovalDecision.guards.Allow(decision) || !decision.remember) return decision;

    if (identity !== null) this.remembered.add(identity.name);

    return ApprovalDecision.cases.Allow.make({ remember: false });
  }
}
