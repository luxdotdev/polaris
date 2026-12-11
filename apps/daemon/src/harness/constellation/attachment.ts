import { Effect } from "effect";
import type { VisualsLevel } from "@polaris/protocol";
import { McpBinding } from "../../mcp/binding.ts";
import { closedResult, missingToolFinding, revokedFinding } from "../../mcp/revocation.ts";
import type { McpToolResult } from "../../mcp/tools/shared.ts";
import {
  availableConstellationTools,
  type BoundTool,
  type ConstellationCommands,
  type LeadStarted,
  withheldToolResult,
} from "../../mcp/tools.ts";
import { McpTokens, leadStarted } from "../../mcp/tokens.ts";
import type { TurnRetryGuard } from "../HarnessDriver.ts";
import { constellationInstructions } from "./skills.ts";

export interface ConstellationAttachment {
  readonly sessionId: McpBinding["sessionId"];
  readonly instructions: string;
  readonly url: string;
  readonly tools: ReadonlyArray<BoundTool>;
  readonly listTools?: () => Promise<ReadonlyArray<BoundTool>>;
  /** The coded result for a call on a tool this binding doesn't offer now (ENG-1149). */
  readonly refuse?: (name: string) => Promise<McpToolResult>;
  /** The Visuals setting as the session opened (`rich` when absent); `off` drops `visualize`. */
  readonly visuals?: VisualsLevel;
  /** The binding's role; a driver that can't attach MCP may drop only a `Plain` one. */
  readonly role?: McpBinding["_tag"];
  readonly workerRetryGuard?: Effect.Effect<TurnRetryGuard>;
}

export const attachConstellation = Effect.fn("attachConstellation")(function* (
  binding: McpBinding,
  origin: string,
  commands: ConstellationCommands,
  visuals: VisualsLevel = "rich"
) {
  const tokens = yield* McpTokens;
  const token = yield* tokens.issue(binding);

  const started: LeadStarted = yield* leadStarted;

  const options = {
    visualize: visuals !== "off",
    liveMemoryBinding: () => tokens.authenticateNow(token),
  };

  const listTools = async (): Promise<ReadonlyArray<BoundTool>> => {
    const current = await Effect.runPromise(tokens.authenticate(token));

    if (current === null) return [];

    return (await availableConstellationTools(current, commands, started, options)).map(
      (tool): BoundTool => ({
        ...tool,
        call: async (input, signal, meta) => {
          const current = await Effect.runPromise(tokens.authenticate(token));

          const bound =
            current === null
              ? undefined
              : (await availableConstellationTools(current, commands, started, options)).find(
                  (t) => t.name === tool.name
                );

          return bound === undefined ? refuse(tool.name) : bound.call(input, signal, meta);
        },
      })
    );
  };

  // A closed binding says why; a live one names the tools it has now.
  const refuse = async (name: string): Promise<McpToolResult> => {
    const reason = await Effect.runPromise(
      tokens.revocation(token).pipe(Effect.orElseSucceed(() => null))
    );

    if (reason !== null) return closedResult(revokedFinding(reason));
    const withheld = await withheldToolResult(commands, binding.sessionId, name);

    if (withheld !== null) return withheld;

    return closedResult(
      missingToolFinding(
        name,
        (await listTools()).map((tool) => tool.name)
      )
    );
  };

  const tools = yield* Effect.promise(listTools);

  return {
    sessionId: binding.sessionId,
    instructions: constellationInstructions(binding),
    url: `${origin}/mcp/${token}${visuals === "off" ? "?visuals=off" : ""}`,
    tools,
    listTools,
    refuse,
    visuals,
    role: binding._tag,
    ...(McpBinding.guards.Worker(binding) && { workerRetryGuard: tokens.workerRetryGuard(token) }),
  } satisfies ConstellationAttachment;
});
