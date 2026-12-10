import type { PermissionMode } from "@polaris/protocol";
import { Effect } from "effect";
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

  const change = Effect.fnUntraced(function* (
    mode: PermissionMode,
    { conn, sessionId }: { readonly conn: AgentConnection; readonly sessionId: string }
  ) {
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

    yield* conn.request("session/set_mode", { sessionId, modeId: id });

    // An empty legacy response does not report the current mode. Capped Sessions use the agent update.
    if (!capped) options.rememberLegacyMode(id);
  });

  const apply = (mode: PermissionMode, agent: Parameters<typeof change>[1]) => {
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
