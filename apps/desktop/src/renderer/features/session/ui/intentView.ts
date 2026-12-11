/**
 * What the Intent column shows (11-4, ADR 0145): a placeholder until the session is in, then
 * the composer's slot. One function decides from every input, so each reason is named once.
 */
import type { Harness } from "@polaris/ui";
import { Data } from "effect";

export type IntentView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  /** No Snapshot, and its Host isn't connected: the away line says which. */
  Away: { readonly text: string };
  /** Its Host's list is current and no longer has it. */
  Missing: { readonly host: string };
  Composer: { readonly harness: Harness };
  /** A Commenter comments; Turns come with the Contributor role. */
  CommentsOnly: Record<never, never>;
  ShareEnded: { readonly notice: string };
  UnknownHarness: { readonly harness: string };
}>;

export const IntentView = Data.taggedEnum<IntentView>();

export interface IntentInput {
  readonly loaded: boolean;
  /** The Host's away line (`awayText`); null while connected. */
  readonly away: string | null;
  /** Whether the Host's current session list has it; unknown before it syncs or for a shared Host. */
  readonly listed: "yes" | "no" | "unknown";
  readonly host: string;
  /** The session's Harness when this app knows it. */
  readonly harness: Harness | null;
  readonly rawHarness: string;
  readonly commenter: boolean;
  readonly ended: string | null;
}

export const intentViewOf = (input: IntentInput): IntentView => {
  if (!input.loaded) {
    if (input.away !== null) return IntentView.Away({ text: input.away });

    return input.listed === "no" ? IntentView.Missing({ host: input.host }) : IntentView.Loading();
  }

  if (input.ended !== null) return IntentView.ShareEnded({ notice: input.ended });

  if (input.commenter) return IntentView.CommentsOnly();

  return input.harness === null
    ? IntentView.UnknownHarness({ harness: input.rawHarness })
    : IntentView.Composer({ harness: input.harness });
};

/** The placeholder's words while there is no session to show; null once there is. */
export const placeholderText = (view: IntentView): string | null =>
  IntentView.$match(view, {
    Loading: () => "Loading the session…",
    Away: ({ text }) => text,
    Missing: ({ host }) => `This session is no longer on ${host}`,
    Composer: () => null,
    CommentsOnly: () => null,
    ShareEnded: () => null,
    UnknownHarness: () => null,
  });

/** Why the composer is missing, under the conversation; null when nothing needs saying. */
export const slotNotice = (view: IntentView): string | null =>
  IntentView.$match(view, {
    Loading: () => null,
    Away: () => null,
    Missing: () => null,
    Composer: () => null,
    CommentsOnly: () => null,
    ShareEnded: ({ notice }) => notice,
    UnknownHarness: ({ harness }) =>
      `This app doesn't know the ${harness} Harness, so it can't send turns to this session`,
  });
