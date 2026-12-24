import type { Capability } from "@polaris/protocol";
import { Context } from "effect";

/** Per-connection annotation set by the `hello` handler: what the Client understands. */
export class ClientCapabilities extends Context.Service<
  ClientCapabilities,
  ReadonlyArray<Capability>
>()("polaris/daemon/engine/ClientCapabilities") {}
