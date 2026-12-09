import { Context, Effect } from "effect";

/** Opens after serve has published its listener. Embedded runtimes have no transport to wait for. */
export const DaemonListening = Context.Reference<Effect.Effect<void>>("polaris/daemon/Listening", {
  defaultValue: () => Effect.void,
});
