/** Answers a Host's inspection requests with what `snapshot` captures; Electron stays in `inspection.ts`. */
import { type DesktopSnapshot, INSPECTION_CAPABILITY } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { heldSessions, type RelaySession } from "./heldSessions.ts";

type InspectionSession = RelaySession<"inspection.watch" | "inspection.respond">;

/** One request stream per live Host connection with user access; reconnect closes the old registration. */
export const inspectionRelay =
  (snapshot: () => Effect.Effect<DesktopSnapshot, unknown>) =>
  (sessions: Stream.Stream<InspectionSession | null>): Effect.Effect<void> =>
    heldSessions(sessions).pipe(
      Stream.switchMap((session) =>
        session === null || !session.capabilities.includes(INSPECTION_CAPABILITY)
          ? Stream.empty
          : session.client["inspection.watch"]({}).pipe(
              Stream.mapEffect(({ requestId }) =>
                snapshot().pipe(
                  Effect.orElseSucceed(() => null),
                  Effect.flatMap((snapshot) =>
                    session.client["inspection.respond"]({ requestId, snapshot })
                  ),
                  Effect.ignore
                )
              ),
              Stream.catch(() => Stream.empty)
            )
      ),
      Stream.runDrain
    );
