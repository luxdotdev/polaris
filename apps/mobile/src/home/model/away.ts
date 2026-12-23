/**
 * What a row says while its Host isn't Connected, from the real Connection State (CONTEXT.md):
 * "vega-studio reconnecting", "Host needs attention", "vega-studio offline". Home, Review and Needs you share it.
 */
import type { ConnectionState } from "@polaris/protocol";
import { shortHostName } from "./format.ts";

export type AwayState = Exclude<ConnectionState, "connected">;

/** Each Connection State short of Connected, as the words after a Host's name. */
export const AWAY_WORD: Readonly<Record<AwayState, string>> = {
  reconnecting: "reconnecting",
  "needs-attention": "needs attention",
  offline: "offline",
};

/** Whether `value` names a Connection State short of Connected. */
export const isAwayState = (value: string | undefined): value is AwayState =>
  value !== undefined && Object.hasOwn(AWAY_WORD, value);

/** The Host (or "Host" when unnamed) and its state; null while Connected. */
export const awayLabel = (connection: ConnectionState, hostName: string | null): string | null =>
  connection === "connected"
    ? null
    : `${hostName === null ? "Host" : shortHostName(hostName)} ${AWAY_WORD[connection]}`;
