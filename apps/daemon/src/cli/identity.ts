import type { Capability } from "@polaris/protocol";

/** The CLI is the Daemon's own binary, so it reads every platform the Daemon names (ADR 0059). */
const capabilities: ReadonlyArray<Capability> = ["host.any-platform"];

/** How the Daemon's own CLI introduces itself in `hello`. */
export const CLI_IDENTITY = {
  clientName: "polaris-cli",
  clientVersion: "0.0.0",
  deviceLabel: "polaris CLI",
  capabilities,
};
