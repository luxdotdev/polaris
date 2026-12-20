/**
 * What the session header shows for sharing (14-6, ADR 0145): Share on your own Host, presence
 * and your role on a Host shared with you, and nothing while neither is known yet.
 */
import type { ShareRole } from "@polaris/protocol";
import { Data, Option } from "effect";

export interface HeaderShareInput {
  /** The Host is one of yours (the app's Host list). */
  readonly own: boolean;
  /** A Host others shared with you: dialled, or listed by the app's sharing feed. */
  readonly shared: boolean;
  /** Your role there, from the same feed; undefined until it lists the session. */
  readonly role: ShareRole | undefined;
}

export type HeaderShareView = Data.TaggedEnum<{
  Owner: Record<never, never>;
  Teammate: { readonly role: Option.Option<ShareRole> };
  /** Neither list knows the Host yet: no Share for a session that may not be yours. */
  Unknown: Record<never, never>;
}>;

export const HeaderShareView = Data.taggedEnum<HeaderShareView>();

export const headerShareOf = ({ own, shared, role }: HeaderShareInput): HeaderShareView => {
  if (shared) return HeaderShareView.Teammate({ role: Option.fromNullishOr(role) });

  return own ? HeaderShareView.Owner() : HeaderShareView.Unknown();
};
