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
import {
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  daybreakAccessOf,
  isLegacyDaybreakId,
  Model,
  ModelAccess,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import type { HarnessError, ModelListing } from "../HarnessDriver.ts";
import { codexHome } from "../limits/rollout.ts";
import { accessDenied } from "../modelAccess.ts";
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

export const toModel = (model: CodexModel): Model => {
  const daybreak = availability(model);

  const fields = {
    id: model.model,
    name: model.displayName,
    description: model.description === "" ? null : model.description,
    efforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort),
    defaultEffort: model.defaultReasoningEffort,
    isDefault: model.isDefault,
    security: false,
    gate: null,
  };

  return new Model(daybreak == null ? fields : { ...fields, daybreak });
};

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
      rows.push(...page.value.data.filter((m) => !m.hidden && !isLegacyDaybreakId(m.model)));
      cursor = page.value.nextCursor;
    } while (cursor !== null);

    return rows;
  });

const availability = ({ availableAccessPrograms: programs }: CodexModel): Model["daybreak"] => {
  if (programs == null) return null;

  switch (programs.daybreakAvailability) {
    case "enrollmentRequired":
      return "enrollmentRequired";
    case "unavailableForModel":
      return "unavailable";
    case "available":
      return programs.cyber.includes("daybreakBlue") ? "available" : "unavailable";
    case undefined:
      return programs.cyber.includes("daybreakBlue") ? null : "unavailable";
    default:
      return null;
  }
};

export const daybreakRefusal = (models: ReadonlyArray<Model>, model: string | null) => {
  const row = models.find((m) => m.id === model);

  if (row?.daybreak === "available") return null;

  if (
    model !== null &&
    (row?.daybreak === "enrollmentRequired" ||
      (row?.daybreak == null && daybreakAccessOf(models) === "notGranted"))
  )
    return accessDenied("codex", model, "daybreak");

  return codexError(DAYBREAK_UNAVAILABLE_ON_MODEL);
};

export const requireDaybreak = (conn: RpcConnection, model: string | null) =>
  Effect.flatMap(
    listRows(conn),
    (rows) => daybreakRefusal(rows.map(toModel), model) ?? Effect.void
  );

const listPages = (conn: RpcConnection): Effect.Effect<ModelListing, HarnessError> =>
  Effect.map(listRows(conn), (rows) => {
    const models = rows.map(toModel);

    return {
      models,
      access: new ModelAccess({ daybreak: daybreakAccessOf(models), cvp: "unknown" }),
    };
  });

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
