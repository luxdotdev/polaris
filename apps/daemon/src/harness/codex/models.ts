/**
 * Codex's Models and reasoning efforts, as `model/list` reports them.
 *
 * Asked of the shared app-server when it is already running; otherwise of a
 * private `codex app-server` on stdio that exits right after, so listing never
 * leaves the detached shared server behind. That costs one short process
 * (~0.5 s) plus whatever Codex fetches to answer; no thread is started.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { type DaybreakAccess, Model, ModelAccess } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import type { HarnessError, ModelListing } from "../HarnessDriver.ts";
import { codexHome } from "../limits/rollout.ts";
import { accessDenied, DAYBREAK_BLUE, gateOf, isSecurityModel } from "../modelAccess.ts";
import * as P from "./protocol.ts";
import { connectAppServer } from "./AppServer.ts";
import {
  codexError,
  codexNotInstalled,
  connectStdio,
  type RpcConnection,
} from "./RpcConnection.ts";

const decodePage = Schema.decodeUnknownOption(P.ModelListResponse);

type CodexModel = (typeof P.ModelListResponse.Type)["data"][number];

export const toModel = (model: CodexModel): Model =>
  new Model({
    id: model.model,
    name: model.displayName,
    description: model.description === "" ? null : model.description,
    efforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort),
    defaultEffort: model.defaultReasoningEffort,
    isDefault: model.isDefault,
    security: isSecurityModel(model.model),
    gate: gateOf(model.model),
  });

/** Every page of `model/list`, without the Models Codex hides from its own picker. */
export const listRows = (conn: RpcConnection) =>
  Effect.gen(function* () {
    const rows: Array<CodexModel> = [];
    let cursor: string | null = null;

    do {
      const params: P.ClientParams["model/list"] = { cursor, includeHidden: false };
      const page = decodePage(yield* conn.request("model/list", params));

      if (Option.isNone(page))
        return yield* codexError("Unexpected model/list response from Codex");
      rows.push(...page.value.data.filter((m) => !m.hidden));
      cursor = page.value.nextCursor;
    } while (cursor !== null);

    return rows;
  });

/** codex 0.172's `DaybreakAvailability` values that mean the caller can't use it. */
const UNAVAILABLE: ReadonlySet<string> = new Set(["enrollmentRequired", "unavailableForModel"]);

/** Daybreak Blue's row decides; without it, a catalog that reports programs hasn't granted it. */
export const daybreakAccess = (rows: ReadonlyArray<CodexModel>): DaybreakAccess => {
  const row = rows.find((model) => model.model === DAYBREAK_BLUE);

  if (row === undefined)
    return rows.some((model) => model.availableAccessPrograms != null) ? "notGranted" : "unknown";
  const programs = row.availableAccessPrograms;

  if (programs == null) return "unknown";
  const blocked = UNAVAILABLE.has(programs.daybreakAvailability ?? "");

  return programs.cyber.includes("daybreakBlue") && !blocked ? "granted" : "notGranted";
};

/** Refuses Daybreak Blue when the account's catalog says Daybreak isn't granted; unknown passes. */
export const requireDaybreak = (conn: RpcConnection, model: string) =>
  Effect.flatMap(listRows(conn), (rows) =>
    daybreakAccess(rows) === "notGranted"
      ? Effect.fail(accessDenied("codex", model, "daybreak"))
      : Effect.void
  );

const listPages = (conn: RpcConnection): Effect.Effect<ModelListing, HarnessError> =>
  Effect.map(listRows(conn), (rows) => ({
    models: rows.map(toModel),
    access: new ModelAccess({ daybreak: daybreakAccess(rows), cvp: "unknown" }),
  }));

export interface ListingConfig {
  readonly codexPath: string | null;
  readonly socketPath: string;
  readonly clientVersion: string;
}

/**
 * Runs `use` on an initialized connection: the shared app-server when it is
 * running, else a private one on stdio that exits with the scope.
 */
export const askAppServer = <A>(
  config: ListingConfig,
  what: string,
  use: (conn: RpcConnection) => Effect.Effect<A, HarnessError>
): Effect.Effect<A, HarnessError> => {
  const { codexPath } = config;

  if (codexPath === null) {
    return Effect.fail(codexNotInstalled());
  }

  return Effect.scoped(
    Effect.gen(function* () {
      const conn = yield* connectAppServer(config.socketPath).pipe(
        Effect.catch(() => connectStdio(codexPath))
      );

      yield* conn.request("initialize", {
        clientInfo: { name: "polaris", title: "Polaris", version: config.clientVersion },
        capabilities: { experimentalApi: false, requestAttestation: false },
      } satisfies P.ClientParams["initialize"]);
      yield* conn.notify("initialized");

      return yield* use(conn);
    })
  ).pipe(
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(codexError(`Codex took too long to list its ${what}`)),
    })
  );
};

export const listCodexModelAccess = (
  config: ListingConfig
): Effect.Effect<ModelListing, HarnessError> => askAppServer(config, "Models", listPages);

export const listCodexModels = (
  config: ListingConfig
): Effect.Effect<ReadonlyArray<Model>, HarnessError> =>
  Effect.map(listCodexModelAccess(config), (listing) => listing.models);

/**
 * When Codex last wrote its sign-in (`$CODEX_HOME/auth.json`'s mtime; never its contents):
 * a new login changes it, so a cached listing is dropped. A token refresh re-lists too.
 */
export const codexAccountKey = (env: NodeJS.ProcessEnv = process.env): string | null => {
  try {
    return String(statSync(join(codexHome(env), "auth.json")).mtimeMs);
  } catch {
    return null;
  }
};
