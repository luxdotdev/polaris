import type { AwayState } from "@polaris/view-state";
import { Match } from "effect";

/** Why no Data Sources list is read while the Host is away, by its Connection State. */
export const hostAwayLine = (connection: AwayState) =>
  Match.value(connection).pipe(
    Match.when("offline", () => "Host offline"),
    Match.when("reconnecting", () => "Reconnecting to the host…"),
    Match.when("needs-attention", () => "Host needs attention"),
    Match.exhaustive
  );
