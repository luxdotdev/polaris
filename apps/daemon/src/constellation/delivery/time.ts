import { Context } from "effect";

/** The timestamps written into Constellation events while deciding a commit. */
export class ConstellationTimestamp extends Context.Reference<() => string>(
  "polaris/daemon/constellation/Timestamp",
  { defaultValue: () => () => new Date().toISOString() }
) {}
