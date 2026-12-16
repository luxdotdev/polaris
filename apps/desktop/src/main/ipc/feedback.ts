/**
 * Feedback's `feedback.*` requests (ADR 0145, ENG-1674): the always-sent context and the send.
 * The Account's statement is made in main and never crosses the bridge.
 */
import { availableParallelism, hostname, totalmem } from "node:os";
import { type AccountRecord, Accounts, isPolarisCloud } from "@polaris/client/accounts";
import {
  AppVersion,
  type FeedbackContext,
  type FeedbackError,
  FeedbackRateLimitedError,
} from "@polaris/feedback";
import { performanceClass } from "@polaris/telemetry/performanceClass";
import { Effect, Option, Schema, SubscriptionRef } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RequestInput } from "../../shared/contract.ts";
import type { FeedbackContextView } from "../../shared/feedbackContract.ts";
import { clientTelemetryBuild } from "../telemetry/consent.ts";
import { diagnosticsBundle, type FeedbackDiagnosticsSource } from "../feedback/diagnostics.ts";
import {
  bundleFits,
  createFeedbackSender,
  type FeedbackAccount,
  type FeedbackAccountChangedError,
  feedbackOrigin,
} from "../feedback/index.ts";
import type { InternetFetch } from "../net.ts";
import type { RequestContext } from "./requests.ts";

/** What Feedback reads from the request context; `relayDevice` and the saver are absent in some tests. */
export type FeedbackIpcContext = Pick<
  RequestContext,
  "appVersion" | "developmentBuild" | "settings" | "relayDevice" | "diagnostics" | "crashPrompts"
>;

// Loaded on send: Electron's `net` isn't there in tests that build these handlers.
const internet: InternetFetch = (url, init) =>
  import("../net.ts").then((net) => net.internetFetch(url, init));

const NO_LOGS = { logsDir: "", redaction: { home: null, secrets: [] } };

const diagnosticsSource = (ctx: FeedbackIpcContext): FeedbackDiagnosticsSource => {
  const base = { ...NO_LOGS, ...ctx.diagnostics, hostname: hostname() };
  const recentSignatures = ctx.crashPrompts?.recentSignatures;

  return recentSignatures === undefined ? base : { ...base, recentSignatures };
};

/** A dev build's version isn't a release one; it reports as 0.0.0 rather than failing. */
const DEV_VERSION = AppVersion.make("0.0.0");

const os = (): FeedbackContext["os"] => {
  if (process.platform === "darwin" || process.platform === "linux") return process.platform;

  return "windows";
};

const contextOf = (ctx: FeedbackIpcContext): Omit<FeedbackContext, "view"> => ({
  appVersion: Option.getOrElse(
    Schema.decodeUnknownOption(AppVersion)(ctx.appVersion),
    () => DEV_VERSION
  ),
  channel: ctx.settings().appUpdateChannel ?? clientTelemetryBuild(ctx.appVersion, true).channel,
  client: "desktop",
  os: os(),
  arch: process.arch === "arm64" ? "arm64" : "x64",
  performanceClass: performanceClass({
    cores: availableParallelism(),
    memGB: totalmem() / 2 ** 30,
  }),
});

const signedIn = (records: ReadonlyArray<AccountRecord>) =>
  records.find((a) => isPolarisCloud(a.server) && a.signedOutAt === null) ?? null;

const accountOf = (
  ctx: FeedbackIpcContext,
  record: AccountRecord | null,
  accounts: Accounts["Service"]
): FeedbackAccount | null =>
  record === null
    ? null
    : {
        id: record.id,
        label: record.commitEmail || record.login,
        statement: () =>
          Effect.runPromise(
            Effect.gen(function* () {
              if (ctx.relayDevice === undefined) return yield* Effect.fail("no device keys");
              const keys = yield* ctx.relayDevice.publicKeys;

              return yield* accounts.statementFor(record.id, keys.noiseKey);
            })
          ),
      };

const currentAccount = Effect.gen(function* () {
  const accounts = yield* Accounts;
  const state = yield* SubscriptionRef.get(accounts.state);

  return { accounts, record: signedIn(state.accounts) };
});

/** The dialog's failure line, after "Couldn't send: ". */
export const feedbackFailure = (error: FeedbackError | FeedbackAccountChangedError): IpcError => ({
  code: error._tag,
  message:
    error instanceof FeedbackRateLimitedError
      ? `you've sent a lot just now; try again in ${Math.max(1, Math.ceil(error.retryAfterSeconds / 60))} min`
      : error.message,
});

export const feedbackHandlers = (ctx: FeedbackIpcContext) => ({
  "feedback.context": () =>
    Effect.map(currentAccount, ({ record }): FeedbackContextView => ({
      context: contextOf(ctx),
      account:
        record === null ? null : { id: record.id, label: record.commitEmail || record.login },
      diagnosticsFit: bundleFits(diagnosticsBundle(diagnosticsSource(ctx))),
    })),
  "feedback.send": (draft: RequestInput<"feedback.send">) =>
    Effect.gen(function* () {
      const { accounts, record } = yield* currentAccount;

      const { submit } = createFeedbackSender({
        context: () => contextOf(ctx),
        account: () => accountOf(ctx, record, accounts),
        diagnostics: () => diagnosticsBundle(diagnosticsSource(ctx)),
        fetch: internet,
        development: ctx.developmentBuild,
        origin: feedbackOrigin(ctx.developmentBuild, process.env),
      });

      return yield* submit(draft).pipe(Effect.mapError(feedbackFailure));
    }),
});
