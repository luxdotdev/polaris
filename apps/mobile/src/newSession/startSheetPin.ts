import type { Model } from "@polaris/protocol";

/** The Model to pin when Daybreak goes on over a displayed default, so the start carries both. */
export const daybreakPin = (input: {
  readonly on: boolean;
  readonly chosen: Model | null;
  readonly shown: Model | null;
}): Model | null => (input.on && input.chosen === null ? input.shown : null);
