import type { Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Clock, Effect } from "effect";
import { HarnessError, type OpenOptions } from "../HarnessDriver.ts";
import type { QueryFn } from "./ClaudeDriver.ts";
import { Inbox } from "./inbox.ts";
import { claudeExecutable } from "./executable.ts";
import { claudeNotInstalled } from "./notInstalled.ts";

const failure = (message: string, cause?: unknown) =>
  new HarnessError(
    cause === undefined ? { harness: "claude", message } : { harness: "claude", message, cause }
  );

const listedModels = (q: Pick<Query, "supportedModels">) =>
  Effect.tryPromise({
    try: () => q.supportedModels(),
    catch: (cause) => failure("Could not verify Claude's auto permission mode", cause),
  });

type ListedModels = Effect.Success<ReturnType<typeof listedModels>>;

const refuseUnsupported = Effect.fnUntraced(function* (models: ListedModels, model: string | null) {
  const selected = model ?? "default";
  const info = models.find((row) => row.value === selected || row.resolvedModel === selected);
  const name = info?.displayName ?? selected;

  if (info?.supportsAutoMode === true) return;

  return yield* failure(
    info?.supportsAutoMode === false
      ? `Claude model ${name} does not support the auto permission mode.`
      : `Claude Code could not verify auto support for model ${name}; update Claude Code or choose a model advertising auto support.`
  );
});

/** Ask the running binary, including its account and alias resolution, rather than pinning a model list. */
export const validateAutoModel = Effect.fn("Claude.validateAutoModel")(function* (
  q: Pick<Query, "supportedModels">,
  model: string | null
) {
  const models = yield* listedModels(q).pipe(
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(failure("Claude Code took too long to verify auto model support")),
    })
  );

  yield* refuseUnsupported(models, model);
});

/** How long a passed preflight stands; `messageAutoFallback` still stops a session that loses auto. */
export const AUTO_CHECK_TTL_MS = 120_000;

/** How long one preflight may take, and how many are tried: only a timeout is tried again (ENG-1167). */
export const AUTO_CHECK_TIMEOUT_MS = 30_000;

export const AUTO_CHECK_TRIES = 2;

const timedOut = () =>
  new HarnessError({
    harness: "claude",
    message: `Checking Claude's auto permission mode timed out: Claude Code did not answer within ${AUTO_CHECK_TIMEOUT_MS / 1000} seconds, ${AUTO_CHECK_TRIES} times. It did not refuse the mode or the model.`,
    timedOut: true,
  });

const textOf = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** The settings files that can refuse auto, by content: a repository's Worktrees share an answer. */
const settingsIn = (cwd: string) =>
  [
    join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json"),
    join(cwd, ".claude", "settings.json"),
    join(cwd, ".claude", "settings.local.json"),
  ].map(textOf);

const binaryAt = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The preflights that passed lately (ENG-1329), so dispatching several workers starts one extra
 * `claude`, not one each. Refusals are never kept, nor anything without a signed-in account.
 */
export const autoChecks = (account: () => string | null) => {
  const passed = new Map<string, number>();

  return {
    keyOf: (path: string, requested: Pick<OpenOptions, "cwd" | "model">) => {
      const who = account();

      return who === null
        ? null
        : JSON.stringify([binaryAt(path), who, requested.model, ...settingsIn(requested.cwd)]);
    },
    holds: (key: string, now: number) => (passed.get(key) ?? 0) > now,
    pass: (key: string, now: number) => {
      for (const [old, until] of passed) if (until <= now) passed.delete(old);

      passed.set(key, now + AUTO_CHECK_TTL_MS);
    },
  };
};

export const validateClaudePermissionMode = Effect.fn("Claude.validatePermissionMode")(function* (
  driver: {
    readonly query: QueryFn;
    readonly claudePath: () => string | null;
    readonly autoChecks: ReturnType<typeof autoChecks>;
  },
  requested: Pick<OpenOptions, "cwd" | "model" | "permissionMode">
) {
  if (requested.permissionMode !== "auto") return;
  const path = driver.claudePath();

  if (path === null) return yield* failure(claudeNotInstalled());

  const key = driver.autoChecks.keyOf(path, requested);

  if (key !== null && driver.autoChecks.holds(key, yield* Clock.currentTimeMillis)) return;

  const options: Options = {
    cwd: requested.cwd,
    ...claudeExecutable(path),
    persistSession: false,
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: ["user", "project", "local"],
    settings: { disableAllHooks: true },
  };

  if (requested.model !== null) options.model = requested.model;

  const probe = Effect.acquireUseRelease(
    Effect.try({
      try: () => {
        const inbox = new Inbox<never>();

        return { inbox, q: driver.query({ prompt: inbox, options }) };
      },
      catch: (cause) => failure("Could not verify Claude's auto permission mode", cause),
    }),
    ({ q }) =>
      listedModels(q).pipe(
        Effect.flatMap((models) => refuseUnsupported(models, requested.model)),
        Effect.andThen(
          Effect.tryPromise({
            try: () => q.setPermissionMode("auto"),
            catch: (cause) =>
              failure("Claude Code refused the auto permission mode for this Workspace", cause),
          })
        )
      ),
    ({ inbox, q }) =>
      Effect.sync(() => {
        inbox.end();
        q.close();
      })
  ).pipe(
    Effect.timeoutOrElse({
      duration: AUTO_CHECK_TIMEOUT_MS,
      orElse: () => Effect.fail(timedOut()),
    })
  );

  yield* probe.pipe(
    Effect.retry({ times: AUTO_CHECK_TRIES - 1, while: (error) => error.timedOut === true })
  );

  if (key !== null) driver.autoChecks.pass(key, yield* Clock.currentTimeMillis);
});

/** Claude can silently fall back on resume or after a model/setting change. Stop before tool execution. */
export const autoFallbackError = (
  requested: OpenOptions["permissionMode"],
  actual: string
): string | null =>
  requested === "auto" && actual !== "auto"
    ? `Claude Code selected ${actual} permissions instead of auto; choose a model supporting auto or change the permission mode.`
    : null;

export const validateRequestedAuto = (
  q: Pick<Query, "supportedModels">,
  mode: OpenOptions["permissionMode"],
  model: string | null,
  readOnly?: boolean
) => (readOnly !== true && mode === "auto" ? validateAutoModel(q, model) : Effect.void);

export const messageAutoFallback = (
  mode: OpenOptions["permissionMode"],
  message: SDKMessage,
  readOnly?: boolean
): string | null => {
  if (readOnly === true || message.type !== "system") return null;

  if (message.subtype !== "init" && message.subtype !== "status") return null;

  if (message.permissionMode === undefined) return null;

  return autoFallbackError(mode, message.permissionMode);
};
