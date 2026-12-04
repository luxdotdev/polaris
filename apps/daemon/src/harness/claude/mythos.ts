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
import { HarnessError, type OpenOptions } from "../HarnessDriver.ts";
import { accessDenied, baseId, gateOf } from "../modelAccess.ts";
import { validateRequestedAuto } from "./autoMode.ts";

/** Where Claude Code keeps its client state: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export const claudeConfigFile = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");

const ClientData = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      accountUuid: Schema.optional(Schema.String),
      organizationUuid: Schema.optional(Schema.String),
    })
  ),
  /** Every account that signed in with this file, by account id. */
  knownAccounts: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  clientDataCacheSlots: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        org: Schema.optional(Schema.String),
        data: Schema.optional(
          Schema.Struct({
            cedar_lagoon: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
          })
        ),
      })
    )
  ),
});

type ClientData = typeof ClientData.Type;

const decodeClientData = Schema.decodeUnknownOption(Schema.fromJsonString(ClientData));

const readClientData = (configFile: string) => {
  try {
    return decodeClientData(readFileSync(configFile, "utf8"));
  } catch {
    return Option.none();
  }
};

/** The signed-in account and organization; null unless both ids are present and non-empty. */
const signedIn = (config: ClientData) => {
  const account = config.oauthAccount?.accountUuid ?? "";
  const org = config.oauthAccount?.organizationUuid ?? "";

  return account === "" || org === "" ? null : { account, org };
};

/**
 * Claude Code cached Mythos for the signed-in account. Slots name only their `org`, so they are
 * the account's only when it is the one account this file has known (`knownAccounts`); otherwise,
 * or with an incomplete sign-in, the cache grants nothing.
 */
export const mythosCached = (configFile: string): boolean =>
  Option.match(readClientData(configFile), {
    onNone: () => false,
    onSome: (config) => {
      const who = signedIn(config);
      const known = Object.keys(config.knownAccounts ?? {});

      if (who === null || known.length !== 1 || known[0] !== who.account) return false;

      return Object.values(config.clientDataCacheSlots ?? {}).some(
        (slot) => slot.org === who.org && slot.data?.cedar_lagoon?.["claude-mythos"] === true
      );
    },
  });

/** The signed-in account and organization, so a cached listing is dropped when they change. */
export const claudeAccountKey = (configFile: string): string | null =>
  Option.match(readClientData(configFile), {
    onNone: () => null,
    onSome: (config) => {
      const who = signedIn(config);

      return who === null ? null : `${who.account}:${who.org}`;
    },
  });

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

/** Switches the live query's Model; a refusal fails the Turn rather than run it on the old one. */
export const switchModel = (q: Pick<Query, "setModel">, model: string | null) =>
  Effect.tryPromise({
    try: () => q.setModel(model ?? undefined),
    catch: (cause) =>
      new HarnessError({
        harness: "claude",
        message: `Claude Code couldn't switch to ${model ?? "the default Model"}, so the Turn wasn't sent.`,
        cause,
      }),
  });
