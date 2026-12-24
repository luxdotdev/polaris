/**
 * What the Duo's Changes tab shows (ENG-1677): the focused Turn, or why there is none yet. Until
 * the thread's fold arrives an away Host says so by name; nothing is loading from it. Pure.
 */
import type { ConnectionState } from "@polaris/protocol";
import { Data } from "effect";
import { awayLabel } from "../home/model/away.ts";
import type { TurnContext } from "./context.ts";

export type ContextShown = Data.TaggedEnum<{
  /** The Host is there (or only just dropped) and the thread's fold is on its way. */
  Connecting: Record<never, never>;
  /** The Host is away and the thread never arrived: "vega-studio offline". */
  Away: { readonly line: string };
  /** The thread is here, with nothing in it to inspect yet. */
  Unfocused: Record<never, never>;
  Focused: { readonly context: TurnContext };
}>;

export const ContextShown = Data.taggedEnum<ContextShown>();

export interface ContextShownInput {
  /** The thread's fold has arrived. */
  readonly folded: boolean;
  readonly context: TurnContext | null;
  readonly connection: ConnectionState;
  readonly hostName: string | null;
}

export const contextShownOf = (input: ContextShownInput): ContextShown => {
  if (input.context !== null) return ContextShown.Focused({ context: input.context });

  if (input.folded) return ContextShown.Unfocused();
  const line = awayLabel(input.connection, input.hostName);

  return line === null ? ContextShown.Connecting() : ContextShown.Away({ line });
};
