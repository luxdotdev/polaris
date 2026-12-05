/**
 * An Agent Session's Aside (ADR 0125): forwards `aside.ask`, `aside.stop` and `aside.clear` to
 * the Host. A refusal crosses IPC as code `AsideRefused` with its reason as the message.
 */
import { AsideRefused } from "@polaris/protocol";
import { Effect } from "effect";
import type { LiveSession } from "@polaris/client";
import type { RequestInput } from "../../shared/contract.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";

const live = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(Effect.flatMap((c) => c.session));

const onLive = <A, E extends { readonly _tag: string; readonly message: string }>(
  hostKey: string,
  use: (session: LiveSession) => Effect.Effect<A, E>
) => live(hostKey).pipe(Effect.flatMap(use), Effect.mapError(toIpcError));

export const asideHandlers = {
  "aside.ask": ({ hostKey, sessionId, question }: RequestInput<"aside.ask">) =>
    onLive(hostKey, (s) =>
      s.client["aside.ask"]({ sessionId, question }).pipe(
        // An empty message makes `toIpcError` send the reason.
        Effect.catchTag("AsideRefused", ({ reason }) =>
          Effect.fail(new AsideRefused({ reason, message: "" }))
        )
      )
    ),
  "aside.stop": ({ hostKey, sessionId, entryId }: RequestInput<"aside.stop">) =>
    onLive(hostKey, (s) => s.client["aside.stop"]({ sessionId, entryId })).pipe(Effect.as(null)),
  "aside.clear": ({ hostKey, sessionId }: RequestInput<"aside.clear">) =>
    onLive(hostKey, (s) => s.client["aside.clear"]({ sessionId })).pipe(Effect.as(null)),
};
