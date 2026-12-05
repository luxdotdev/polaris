/** Handlers for `aside.ask`, `aside.stop` and `aside.clear` (ADR 0125). Requires `Asides`. */
import { AsideRpcs } from "@polaris/protocol";
import { Effect } from "effect";
import { Asides } from "./service.ts";

export const AsideRpcHandlers = AsideRpcs.toLayer(
  Effect.map(Asides, (asides) => ({
    "aside.ask": ({ sessionId, question }) => asides.ask(sessionId, question),
    "aside.stop": ({ sessionId, entryId }) => asides.stop(sessionId, entryId),
    "aside.clear": ({ sessionId }) => asides.clear(sessionId),
  }))
);
