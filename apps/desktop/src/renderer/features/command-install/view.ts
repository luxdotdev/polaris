/**
 * Explicit view state (ADR 0145) for Settings → About → Command line and the setup row under the
 * title bar (01-5): one function from the store to what each shows, so a failed first read is
 * never "Reading…" and PATH instructions belong to an installed command only.
 */
import { Data } from "effect";
import type { CommandInstallView, CommandLocation } from "../../../shared/commandInstall.ts";
import type { CommandInstallState } from "./store.ts";

type Link = CommandInstallView["links"][number];

/** The line under the card that says what to do next. */
export type Guidance = "none" | "needs-daemon" | "add-to-path" | "open-shell";

export type CommandCard = Data.TaggedEnum<{
  Reading: Record<never, never>;
  /** The first read failed: say so and offer Retry. */
  ReadFailed: { readonly message: string };
  /** Not on this platform: the card is hidden. */
  Unsupported: Record<never, never>;
  Ready: {
    readonly view: CommandInstallView;
    readonly link: Link | undefined;
    readonly guidance: Guidance;
    /** A change or a re-read that failed; the view stays as it was. */
    readonly problem: string | null;
    readonly busy: boolean;
  };
}>;

export const CommandCard = Data.taggedEnum<CommandCard>();

const guidanceOf = (view: CommandInstallView, link: Link | undefined): Guidance => {
  if (link?.state === "installed") return link.onPath ? "open-shell" : "add-to-path";

  return view.available ? "none" : "needs-daemon";
};

export const commandCardOf = (
  { view, problem, busy }: CommandInstallState,
  location: CommandLocation
): CommandCard => {
  if (view === null)
    return problem === null ? CommandCard.Reading() : CommandCard.ReadFailed({ message: problem });

  if (!view.supported) return CommandCard.Unsupported();
  const link = view.links.find((entry) => entry.location === location);

  return CommandCard.Ready({ view, link, guidance: guidanceOf(view, link), problem, busy });
};

export type CommandSetup = Data.TaggedEnum<{
  Hidden: Record<never, never>;
  /** The quiet first-run offer; `problem` is a failed install or dismiss, to try again. */
  Offer: { readonly problem: string | null; readonly busy: boolean };
}>;

export const CommandSetup = Data.taggedEnum<CommandSetup>();

export const commandSetupOf = ({ view, problem, busy }: CommandInstallState): CommandSetup =>
  view === null ||
  !view.supported ||
  !view.available ||
  view.dismissed ||
  view.links.some((link) => link.state === "installed")
    ? CommandSetup.Hidden()
    : CommandSetup.Offer({ problem, busy });
