/** A Lead that led two Constellations before this one (ENG-1068): the header's selector. */
import { ConstellationId } from "@polaris/protocol";
import type { ConstellationRecord } from "../model/index.ts";
import { c1Record, completedAttempts } from "./graph.ts";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const DAY = 24 * 60;

export const PARITY = ConstellationId.make("c-parity");

/** The running one, started after the others; the tab opens on it. */
export const gatewayRecord = (): ConstellationRecord =>
  c1Record({
    id: ConstellationId.make("c-gateway"),
    name: "Antigravity tool gateway (ENG-1065)",
    createdAt: ago(240),
  });

/** Listed before the running one, as the Daemon may send them. */
export const formerRecords = (): ReadonlyArray<ConstellationRecord> => [
  c1Record({
    id: ConstellationId.make("c-pilot"),
    name: "Constellations pilot",
    state: "archived",
    attempts: completedAttempts(),
    createdAt: ago(30 * DAY),
  }),
  c1Record({
    id: PARITY,
    name: "Harness parity (ENG-1041)",
    state: "completed",
    attempts: completedAttempts(),
    createdAt: ago(2 * DAY),
  }),
];
