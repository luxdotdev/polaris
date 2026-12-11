/** The public gate (ENG-1390): /stats publishes nothing until the last day counted has 25 eligible live Hosts. */
import { PUBLIC_FLOOR } from "./floor";
import type { StatsSnapshot } from "./types";

export const statsGateOpen = (
  snapshot: Pick<StatsSnapshot, "origin" | "latestDayHosts"> | null
): boolean =>
  snapshot !== null && snapshot.origin === "live" && snapshot.latestDayHosts >= PUBLIC_FLOOR;
