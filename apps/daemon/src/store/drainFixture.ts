import { Context, type Effect } from "effect";

/** Test gates before the first take and after the final empty check, while the writer flag is held. */
export const DrainFixture = Context.Reference<
  | {
      readonly beforeTake?: Effect.Effect<void>;
      readonly afterEmpty?: Effect.Effect<void>;
    }
  | undefined
>("polaris/daemon/store/DrainFixture", { defaultValue: () => undefined });
