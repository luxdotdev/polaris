import type { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { ProtectTransfer } from "./EventStore.ts";

/** Admit only the attributed prose about to be delivered, inside the EventStore decision. */
export const admitAttributedText = Effect.fnUntraced(function* (
  sources: ReadonlyArray<SessionId> | undefined,
  recipient: SessionId,
  protect: ProtectTransfer,
  nonempty: boolean
) {
  if (!nonempty) return true;

  // An empty list denotes owner/system text; missing provenance is not owner authority.
  if (sources === undefined) return false;

  for (const source of sources) if (!(yield* protect(source, recipient))) return false;

  return true;
});
