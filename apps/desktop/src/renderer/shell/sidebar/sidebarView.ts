/**
 * What the Orchestrate sidebar shows (16-3): the inbox, the place's sessions, or the placeholder
 * when no Workspace or Host is chosen. The header and the body both read it, so an Inbox header
 * always sits over the inbox.
 */
import { Data } from "effect";
import type { SidebarView } from "../../routes/selection.ts";

export type SidebarBody = Data.TaggedEnum<{
  /** Needs you: the inbox, whatever is chosen, under the inbox's header. */
  Inbox: Record<never, never>;
  /** The chosen Workspace's sessions, or the chosen machine's groups. */
  Sessions: Record<never, never>;
  /** No Workspace (Workspace bar) or no Host (machine bar) yet. */
  Placeholder: Record<never, never>;
}>;

export const SidebarBody = Data.taggedEnum<SidebarBody>();

export interface SidebarInput {
  readonly sidebar: SidebarView;
  /** A Workspace (Workspace bar) or a Host (machine bar) is chosen and known. */
  readonly placed: boolean;
}

export const sidebarBodyOf = ({ sidebar, placed }: SidebarInput): SidebarBody => {
  if (sidebar === "needs-you") return SidebarBody.Inbox();

  return placed ? SidebarBody.Sessions() : SidebarBody.Placeholder();
};
