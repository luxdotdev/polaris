/**
 * A session row as one view (16-4): its tile, tone, line, label and hover card all come from
 * here, for the full row and the compact one, so a dismissed or Watch Turn session reads the
 * same in every part. The caller passes `rowEntry(entry)`: a Watch Turn's Working shows Idle.
 */
import type { SessionState } from "@polaris/protocol";
import { Data } from "effect";
import { isWaiting, type Waiting } from "../../features/session/model/background.ts";
import { shownState } from "../../routes/topBar.ts";
import type { SessionEntry } from "../../store/hostModel.ts";
import { sessionLine, sessionStateLabel } from "../copy.ts";

export type RowView = Data.TaggedEnum<{
  /** An approval, a question or a secret, not dismissed: the loud row with its hover card. */
  NeedsYou: { readonly line: string };
  /** Idle, waiting on its background tasks or Subagents, which its hover card lists. */
  Waiting: { readonly line: string; readonly waiting: Waiting };
  Plain: { readonly state: SessionState; readonly line: string };
}>;

export const RowView = Data.taggedEnum<RowView>();

export interface RowInput {
  readonly entry: SessionEntry;
  /** Dismissed from Needs You on this Mac: calm until the session changes. */
  readonly dismissed: boolean;
  readonly activity: string | null;
  readonly waiting: Waiting;
}

/** What a dismissed session shows: its calm state, with nothing it asked for. */
const calm = (entry: SessionEntry, state: SessionState): SessionEntry =>
  state === entry.session.state && entry.pendingApprovals.length === 0
    ? entry
    : { ...entry, pendingApprovals: [], session: { ...entry.session, state } };

export const sessionRowOf = ({ entry, dismissed, activity, waiting }: RowInput): RowView => {
  const state = shownState(entry, dismissed);

  if (state === "needs-you")
    return RowView.NeedsYou({ line: sessionLine(entry, activity, waiting) });

  const line = sessionLine(dismissed ? calm(entry, state) : entry, activity, waiting);

  return state === "idle" && isWaiting(waiting)
    ? RowView.Waiting({ line, waiting })
    : RowView.Plain({ state, line });
};

/** The tile's, glyph's and `data-state`'s Session State. */
export const rowState = (view: RowView): SessionState =>
  RowView.$match(view, {
    NeedsYou: () => "needs-you" as const,
    Waiting: () => "idle" as const,
    Plain: ({ state }) => state,
  });

export const rowTone = (view: RowView): "needs-you" | "quiet" | "default" =>
  RowView.$match(view, {
    NeedsYou: () => "needs-you" as const,
    Waiting: () => "default" as const,
    Plain: ({ state }) => (state === "dormant" ? "quiet" : "default"),
  });

/** The state's words for assistive tech: a waiting row says so. */
export const rowLabel = (view: RowView): string =>
  RowView.$is("Waiting")(view) ? "waiting" : sessionStateLabel[rowState(view)];
