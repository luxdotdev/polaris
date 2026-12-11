/**
 * Explicit view state (ADR 0145) for Settings → About → Command line and the setup row under the
 * title bar (01-5): one function from the store to what each shows, so a failed first read is
 * never "Reading…" and PATH instructions belong to an installed command only.
 */
import { Data } from "effect";
import type { CommandInstallView, CommandLocation } from "../../../shared/commandInstall.ts";
import type { CommandInstallState } from "./store.ts";

type Link = CommandInstallView["links"][number];

export const PATH_DIR: Readonly<Record<CommandLocation, string>> = {
  user: "~/.local/bin",
  system: "/usr/local/bin",
};

/** The picked location, else where the command is installed, else the user's bin. */
export const locationOf = (
  { view }: CommandInstallState,
  selection: CommandLocation | null
): CommandLocation =>
  selection ?? view?.links.find((entry) => entry.state === "installed")?.location ?? "user";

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
    readonly installed: boolean;
    /** Install or Uninstall can run: not busy, no conflict, and a Daemon to install with. */
    readonly canChange: boolean;
    readonly caption: string;
  };
}>;

export const CommandCard = Data.taggedEnum<CommandCard>();

const guidanceOf = (view: CommandInstallView, link: Link | undefined): Guidance => {
  if (link?.state === "installed") return link.onPath ? "open-shell" : "add-to-path";

  return view.available ? "none" : "needs-daemon";
};

const captionOf = (link: Link | undefined, location: CommandLocation): string => {
  if (link?.state === "conflict") return `${link.path} belongs to another command; it will be kept`;

  return link?.state === "installed"
    ? `Installed at ${PATH_DIR[location]}/polaris`
    : "Run polaris from your terminal";
};

export const commandCardOf = (
  { view, problem, busy }: CommandInstallState,
  location: CommandLocation
): CommandCard => {
  if (view === null)
    return problem === null ? CommandCard.Reading() : CommandCard.ReadFailed({ message: problem });

  if (!view.supported) return CommandCard.Unsupported();
  const link = view.links.find((entry) => entry.location === location);

  const installed = link?.state === "installed";

  return CommandCard.Ready({
    view,
    link,
    guidance: guidanceOf(view, link),
    problem,
    busy,
    installed,
    canChange:
      !busy && link !== undefined && link.state !== "conflict" && (installed || view.available),
    caption: captionOf(link, location),
  });
};

export type CommandSetup = Data.TaggedEnum<{
  Hidden: Record<never, never>;
  /** The quiet first-run offer; `problem` is a failed install or dismiss, to try again. */
  Offer: { readonly problem: string | null; readonly busy: boolean };
}>;

export const CommandSetup = Data.taggedEnum<CommandSetup>();

export const commandSetupOf = ({ view, offerProblem, busy }: CommandInstallState): CommandSetup =>
  view === null ||
  !view.supported ||
  !view.available ||
  view.dismissed ||
  view.links.some((link) => link.state === "installed")
    ? CommandSetup.Hidden()
    : CommandSetup.Offer({ problem: offerProblem, busy });

export interface PaletteChoice {
  readonly location: CommandLocation;
  readonly title: string;
  readonly detail: string;
  readonly disabled: boolean;
}

export type CommandPalette = Data.TaggedEnum<{
  /** Not read yet, or not on this platform: no commands. */
  None: Record<never, never>;
  Commands: {
    readonly choices: ReadonlyArray<PaletteChoice>;
    /** One Uninstall command per installed link. */
    readonly uninstall: ReadonlyArray<Link>;
    readonly enabled: boolean;
  };
}>;

export const CommandPalette = Data.taggedEnum<CommandPalette>();

const choiceDetail = (link: Link): string => {
  if (link.state === "installed") return "Already installed";

  if (link.state === "conflict") return "An existing command will be kept";

  return link.location === "system" ? "Requires administrator authorization" : "For your user";
};

/** The palette's Install and Uninstall commands, from the same store as the card and row. */
export const commandPaletteOf = ({
  view,
  busy,
}: Pick<CommandInstallState, "view" | "busy">): CommandPalette =>
  view === null || !view.supported
    ? CommandPalette.None()
    : CommandPalette.Commands({
        choices: view.links.map((link) => ({
          location: link.location,
          title: PATH_DIR[link.location],
          detail: choiceDetail(link),
          disabled: !view.available || link.state !== "absent",
        })),
        uninstall: view.links.filter((link) => link.state === "installed"),
        enabled: !busy,
      });
