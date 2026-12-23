import type { SessionId } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { workingTurn } from "../store/model.ts";
import { logRedactedError } from "../secrets/liveRedaction.ts";
import type { EngineRuntime, EventSource } from "./runtime.ts";
import { harnessRecordedError } from "./supervisor.errors.ts";

/** The stream and the native owner have independent lifetimes (ADR 0143). */
export const attachmentLost = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  id: SessionId,
  entry: EventSource,
  error: string | null,
  at: string,
  onStop: () => void = () => {}
) {
  const live = rt.live.get(id);

  if (entry.stopping || (entry.session !== undefined && live !== entry)) return;
  entry.stopping = true;
  onStop();

  const ticket =
    live !== undefined && live === entry && live.subagentMode !== undefined
      ? rt.detachedOwners.capture(id, live)
      : undefined;

  const record = (yield* rt.store.model).sessions.get(id);
  const turn = record && workingTurn(record);

  const errorRecorded =
    error !== null && turn !== undefined && (yield* harnessRecordedError(rt.store, turn.id));

  const result = yield* rt.signal(id, { type: "harness.exited", error, errorRecorded, at });

  if (rt.live.get(id) === entry) rt.live.delete(id);

  if (ticket !== undefined) {
    if ("model" in result && result.model.sessions.get(id)?.session.subagent?.stopPending)
      yield* ticket.confirm.pipe(
        Effect.catchCause(logRedactedError(`recording owner exit for ${id} failed`)),
        Effect.forkIn(rt.engineScope)
      );
    else ticket.forget();
  }

  rt.dropProgress(id);
  yield* rt.cancelIdle(id);
  yield* Scope.close(entry.scope, Exit.void);
});
