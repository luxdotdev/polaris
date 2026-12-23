import type { PermissionMode } from "@polaris/protocol";
import { type Duration, Effect, Latch } from "effect";
import type { HarnessError } from "../HarnessDriver.ts";
import type { AgentConnection } from "./AgentConnection.ts";
import { type AcpHarness, modeFor } from "./harnesses.ts";
import { choices } from "./models.ts";
import type * as P from "./protocol.ts";

interface ModeOptions {
  readonly harness: AcpHarness;
  readonly name: string;
  readonly capped: boolean;
  readonly onArgv: boolean;
  readonly fail: (message: string, cause?: unknown) => HarnessError;
  readonly configOptions: () => ReadonlyArray<P.ConfigOption>;
  readonly modes: () => P.ModeState | null;
  readonly setConfig: (change: {
    readonly configId: string;
    readonly value: string;
  }) => Effect.Effect<void, HarnessError>;
  readonly rememberLegacyMode: (id: string) => void;
  readonly observeLegacyMode: (listener: (modeId: string) => void) => () => void;
  /** How long a capped legacy mode waits for confirmation after `session/set_mode`; injectable for tests. */
  readonly legacyModeTimeout?: Duration.Input | undefined;
}

interface ModeAgent {
  readonly conn: AgentConnection;
  readonly sessionId: string;
}

export const isModeConfig = (o: P.ConfigOption) => o.category === "mode" && o.type === "select";

export const sessionMode = (options: ModeOptions) => {
  const { harness, name, fail, capped } = options;
  const required = (mode: PermissionMode) => capped && mode !== "full-access";

  const selected = (mode: PermissionMode) => {
    const config = options.configOptions().find(isModeConfig);

    const legacy = options.modes();

    const ids =
      config === undefined
        ? (legacy?.availableModes ?? []).map((m) => m.id)
        : choices(config).map((choice) => choice.value);

    const supported =
      required(mode) && mode === "plan"
        ? ids.filter((id) => id !== "default" && id !== "ask")
        : ids;

    return {
      id: modeFor(mode, supported, harness),
      current: config === undefined ? legacy?.currentModeId : config.currentValue,
      configId: config?.id,
    };
  };

  const unconfirmed = (mode: PermissionMode, cause?: unknown) =>
    fail(
      `${name} did not confirm the ${mode} permission mode. Choose a supported permission mode within the parent's cap, or choose a different Harness.`,
      cause
    );

  const refusal = (mode: PermissionMode) => {
    if (!required(mode)) return null;
    const { id, current } = selected(mode);

    return id !== null && id === current ? null : unconfirmed(mode);
  };

  const changeLegacy = Effect.fnUntraced(function* (
    mode: PermissionMode,
    modeId: string,
    { conn, sessionId }: ModeAgent
  ) {
    const request = conn.request("session/set_mode", { sessionId, modeId });

    if (required(mode)) {
      const confirmed = yield* Latch.make();

      return yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          options.observeLegacyMode((reported) => {
            if (reported === modeId) confirmed.openUnsafe();
            else confirmed.closeUnsafe();
          })
        ),
        () =>
          request.pipe(
            Effect.andThen(
              options.legacyModeTimeout === undefined
                ? confirmed.await
                : confirmed.await.pipe(
                    Effect.timeout(options.legacyModeTimeout),
                    Effect.mapError((cause) => unconfirmed(mode, cause))
                  )
            )
          ),
        (unsubscribe) => Effect.sync(unsubscribe)
      );
    }

    yield* request;

    if (!capped) options.rememberLegacyMode(modeId);
  });

  const change = Effect.fnUntraced(function* (mode: PermissionMode, agent: ModeAgent) {
    const { id, current, configId } = selected(mode);

    if (id === null) {
      if (harness.requireMode)
        return yield* fail(`${name} did not offer the ${mode} permission mode`);

      return;
    }

    if (id === current || options.onArgv) return;

    if (configId !== undefined) {
      yield* options.setConfig({ configId, value: id });

      if (
        (harness.requireMode || required(mode)) &&
        !options.configOptions().some((o) => o.id === configId && o.currentValue === id)
      )
        return yield* fail(`${name} did not apply the ${mode} permission mode`);

      return;
    }

    yield* changeLegacy(mode, id, agent);
  });

  const apply = (mode: PermissionMode, agent: ModeAgent) => {
    const changed = change(mode, agent);

    return required(mode)
      ? changed.pipe(
          Effect.timeout("5 seconds"),
          Effect.mapError((cause) => unconfirmed(mode, cause)),
          Effect.andThen(
            Effect.suspend(() => {
              const reason = refusal(mode);

              return reason === null ? Effect.void : Effect.fail(reason);
            })
          )
        )
      : changed;
  };

  return { apply, refusal, required };
};
