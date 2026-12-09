/**
 * A Navigator's Watch Turns (ADR 0124): each run of them folds into one disclosure, and only
 * what it said through `message_user` shows inline. Developer Mode shows them in full.
 */
import { type TurnItem, watchTriggered } from "@polaris/protocol";
import { Option, Predicate, Schema } from "effect";
import type { SessionEntry } from "../../../store/hostModel.ts";
import { entriesInStartOrder, type TurnView } from "../../../store/sessionModel.ts";
import type { ItemView } from "./items.ts";
import { polarisTool } from "./runs.ts";
import { lastView, openingView, type TurnGroup } from "./turnGroups.ts";

/** A shown Turn a Watch Turn opens. */
export const isWatchGroup = (group: TurnGroup): boolean =>
  watchTriggered(openingView(group).turn.trigger);

/** The fold key of the run a Watch Turn opens: apart from the Turn's own fold. */
export const watchRunKey = (turnId: string): string => `watch:${turnId}`;

/** The disclosure a run of Watch Turns folds into. */
export interface WatchRun {
  /** The run's first shown Turn's id. */
  readonly turnId: string;
  /** Watch Turns in the run. */
  readonly count: number;
  /** Its last Turn still runs. */
  readonly live: boolean;
  readonly startedAt: string;
}

export const watchRun = (groups: ReadonlyArray<TurnGroup>): WatchRun => {
  // SAFETY: a run is only built from at least one group.
  const first = groups[0] as TurnGroup;
  // SAFETY: as above.
  const last = groups.at(-1) as TurnGroup;

  return {
    turnId: first.id,
    count: groups.length,
    live: lastView(last).turn.status === "working",
    startedAt: openingView(first).turn.startedAt,
  };
};

/** "Checked the lead · 14 times"; "Checking the lead" while its last Turn runs. */
export const watchRunLabel = (run: Pick<WatchRun, "count" | "live">): string => {
  const verb = run.live ? "Checking the lead" : "Checked the lead";

  return run.count === 1 ? verb : `${verb} · ${run.count} times`;
};

const MessageUserInput = Schema.Struct({ text: Schema.String });

const decodeText = Schema.decodeUnknownOption(MessageUserInput);

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

export const isMessageUser = (item: TurnItem | null): item is ToolCall =>
  item !== null &&
  Predicate.isTagged(item, "ToolCall") &&
  polarisTool(item.name) === "message_user";

const viewItems = (view: TurnView): ReadonlyArray<TurnItem | null> =>
  entriesInStartOrder(view).map((e) => (e.kind === "completed" ? e.item : e.live.item));

/** One `message_user` call's text, as the reply it reads as. */
export interface MessageToUser {
  /** The Daemon Turn it came in. */
  readonly partId: string;
  readonly item: ItemView;
}

export const messageUserItem = (call: ToolCall): ItemView | null => {
  if (call.status !== "completed") return null;

  const text = Option.match(decodeText(call.input), {
    onNone: () => "",
    onSome: (input) => input.text.trim(),
  });

  return text === "" ? null : { kind: "message", id: call.id, live: false, text };
};

/**
 * What the Navigator said to the user in a shown Turn (`message_user`, D5), as its replies: the
 * call's text, an `update` or a `decision` alike. A call the user declined says nothing.
 */
export const messagesToUser = (group: TurnGroup): ReadonlyArray<MessageToUser> =>
  group.views.flatMap((view) =>
    viewItems(view).flatMap((item): Array<MessageToUser> => {
      const said = isMessageUser(item) ? messageUserItem(item) : null;

      return said === null ? [] : [{ partId: view.turn.id, item: said }];
    })
  );

/**
 * A session as its row shows it: Idle, not Working, during a Watch Turn. Only the view changes;
 * the Session State stays Working (ADR 0124).
 */
export const rowEntry = (entry: SessionEntry): SessionEntry =>
  entry.watchTurn === true && entry.session.state === "working"
    ? { ...entry, session: { ...entry.session, state: "idle" } }
    : entry;
