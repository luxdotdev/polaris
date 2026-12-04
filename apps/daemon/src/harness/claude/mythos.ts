/**
 * Mythos on Claude (ENG-1084). Claude Code's `supportedModels()` lists the Mythos Models an
 * account may use; its cached client data in `.claude.json` (`cedar_lagoon.claude-mythos`) is
 * the fallback when the list can't be had. Mythos access implies the Cyber Verification Program.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelInfo, Query } from "@anthropic-ai/claude-agent-sdk";
import type { CvpAccess } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import type { OpenOptions } from "../HarnessDriver.ts";
import { accessDenied, baseId, gateOf } from "../modelAccess.ts";
import { validateRequestedAuto } from "./autoMode.ts";

/** Where Claude Code keeps its client state: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export const claudeConfigFile = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");

const ClientData = Schema.Struct({
  clientDataCacheSlots: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        data: Schema.optional(
          Schema.Struct({
            cedar_lagoon: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
          })
        ),
      })
    )
  ),
});

const decodeClientData = Schema.decodeUnknownOption(Schema.fromJsonString(ClientData));

/** Claude Code cached Mythos access for some account on this Host; false when unreadable. */
export const mythosCached = (configFile: string): boolean => {
  let text: string;

  try {
    text = readFileSync(configFile, "utf8");
  } catch {
    return false;
  }

  return Option.match(decodeClientData(text), {
    onNone: () => false,
    onSome: (config) =>
      Object.values(config.clientDataCacheSlots ?? {}).some(
        (slot) => slot.data?.cedar_lagoon?.["claude-mythos"] === true
      ),
  });
};

const isMythosRow = (info: ModelInfo) => gateOf(info.resolvedModel ?? info.value) === "mythos";

/** CVP from Claude Code's list: granted when it offers a Mythos Model, otherwise unknown. */
export const cvpAccess = (infos: ReadonlyArray<ModelInfo>): CvpAccess =>
  infos.some(isMythosRow) ? "granted" : "unknown";

/** The list offers `model` (an id, a `[1m]` variant, or Claude Code's `mythos` alias). */
const offers = (infos: ReadonlyArray<ModelInfo>, model: string) =>
  infos.some(
    (info) =>
      isMythosRow(info) &&
      (model === "mythos" ||
        [info.value, info.resolvedModel].some(
          (id) => id !== undefined && baseId(id) === baseId(model)
        ))
  );

/**
 * Refuses a Mythos `model` the account can't use, asking the session's own query; only when
 * the list can't be had does the cache answer. Any other Model passes without a request.
 */
export const requireMythos = (
  q: Pick<Query, "supportedModels">,
  model: string | null,
  configFile: string
) =>
  Effect.gen(function* () {
    if (model === null || gateOf(model) !== "mythos") return;

    const listed = yield* Effect.tryPromise(() => q.supportedModels()).pipe(
      Effect.timeout("30 seconds"),
      Effect.option
    );

    const granted = Option.match(listed, {
      onNone: () => mythosCached(configFile),
      onSome: (infos) => offers(infos, model),
    });

    if (!granted) return yield* accessDenied("claude", model, "mythos");
  });

/** A session's checks before it runs on `model`: auto mode's support, then Mythos access. */
export const validateModel = (
  q: Pick<Query, "supportedModels">,
  mode: OpenOptions["permissionMode"],
  model: string | null,
  options: Pick<OpenOptions, "readOnly" | "environment">
) =>
  validateRequestedAuto(q, mode, model, options.readOnly).pipe(
    Effect.andThen(
      requireMythos(q, model, claudeConfigFile({ ...process.env, ...options.environment }))
    )
  );
