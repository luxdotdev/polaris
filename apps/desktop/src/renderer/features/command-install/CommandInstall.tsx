import {
  cn,
  SettingsButton,
  SettingsCard,
  SettingsRow,
  SettingsSelect,
  SettingsWell,
} from "@polaris/ui";
import { Match } from "effect";
import { useEffect, useState } from "react";
import type { CommandLocation } from "../../../shared/commandInstall.ts";
import type { ContributedCommand } from "../../routes/commands.ts";
import { useApp, useCommands, useShellActions } from "../../shell/hooks.ts";
import {
  changeCommandInstall,
  dismissCommandInstall,
  refreshCommandInstall,
  retryCommandInstall,
  useCommandInstall,
} from "./store.ts";
import { CommandCard, commandCardOf, CommandSetup, commandSetupOf, type Guidance } from "./view.ts";

const PATH_DIR: Readonly<Record<CommandLocation, string>> = {
  user: "~/.local/bin",
  system: "/usr/local/bin",
};

const PATH_EXPORT: Readonly<Record<CommandLocation, string>> = {
  user: 'export PATH="$HOME/.local/bin:$PATH"',
  system: 'export PATH="/usr/local/bin:$PATH"',
};

const GuidanceLine = ({
  guidance,
  location,
}: {
  readonly guidance: Guidance;
  readonly location: CommandLocation;
}) =>
  Match.value(guidance).pipe(
    Match.when("none", () => null),
    Match.when("needs-daemon", () => <p>Install the local daemon from Settings → Hosts first.</p>),
    Match.when("add-to-path", () => (
      <p>
        Add <code>{PATH_DIR[location]}</code> to PATH in your shell configuration, then open a new
        shell. For sh, bash or zsh: <code>{PATH_EXPORT[location]}</code>
      </p>
    )),
    Match.when("open-shell", () => (
      <p>
        Open a new shell and run <code>polaris version</code>.
      </p>
    )),
    Match.exhaustive
  );

const STATUS = "px-panel text-caption text-text-subtle flex flex-col gap-1 py-2";

const Ready = ({
  card,
  location,
  onLocation,
}: {
  readonly card: Extract<CommandCard, { readonly _tag: "Ready" }>;
  readonly location: CommandLocation;
  readonly onLocation: (location: CommandLocation) => void;
}) => {
  const { view, link, guidance, problem, busy } = card;
  const installed = link?.state === "installed";

  const caption =
    link?.state === "conflict"
      ? `${link.path} belongs to another command; it will be kept`
      : installed
        ? `Installed at ${PATH_DIR[location]}/polaris`
        : "Run polaris from your terminal";

  return (
    <>
      <SettingsWell>
        <SettingsRow title="polaris command" caption={caption}>
          <SettingsSelect<CommandLocation>
            label="Command location"
            value={location}
            disabled={busy}
            options={view.links.map((entry) => ({
              value: entry.location,
              label: entry.location === "user" ? "~/.local/bin" : "/usr/local/bin · administrator",
            }))}
            onChange={onLocation}
          />
          <SettingsButton
            disabled={
              busy ||
              link === undefined ||
              link.state === "conflict" ||
              (!installed && !view.available)
            }
            onClick={() => void changeCommandInstall(installed ? "uninstall" : "install", location)}
          >
            {busy ? "Changing command…" : installed ? "Uninstall" : "Install"}
          </SettingsButton>
        </SettingsRow>
      </SettingsWell>
      <div className={STATUS} role="status">
        <GuidanceLine guidance={guidance} location={location} />
        {problem === null ? null : <p>{problem}</p>}
      </div>
    </>
  );
};

/** Settings → About, scoped to this Client's machine. */
export const CommandInstallCard = () => {
  const state = useCommandInstall();
  useEffect(() => {
    void refreshCommandInstall();
  }, []);

  const [selection, setLocation] = useState<CommandLocation | null>(null);

  const location =
    selection ?? state.view?.links.find((entry) => entry.state === "installed")?.location ?? "user";

  const card = commandCardOf(state, location);

  if (CommandCard.$is("Unsupported")(card)) return null;

  return (
    <SettingsCard title="Command line" aside="This machine" data-testid="command-install-card">
      {CommandCard.$match(card, {
        Reading: () => (
          <p className={STATUS} role="status">
            Reading command installation…
          </p>
        ),
        ReadFailed: ({ message }) => (
          <div className={cn(STATUS, "flex-row items-center gap-3")} role="status">
            <p className="min-w-0 flex-1">{message}</p>
            <SettingsButton onClick={() => void retryCommandInstall()}>Retry</SettingsButton>
          </div>
        ),
        Unsupported: () => null,
        Ready: (ready) => <Ready card={ready} location={location} onLocation={setLocation} />,
      })}
    </SettingsCard>
  );
};

/** Quiet, dismissable setup row after Welcome; commands remain available after dismissal. */
export const CommandInstallSetup = () => {
  const state = useCommandInstall();
  const { view, busy } = state;
  const commands = useCommands();
  const { openSettings } = useShellActions();

  const connected = useApp((s) =>
    s.hosts.some((host) => host.key === "local" && host.status.state === "connected")
  );

  useEffect(() => {
    void refreshCommandInstall();
  }, [connected]);

  useEffect(() => {
    if (!view?.supported) return;
    const installed = view.links.filter((link) => link.state === "installed");

    return commands.contribute([
      {
        id: "command.install",
        title: "Install polaris command…",
        palette: {
          group: "app",
          keywords: ["cli", "path", "shell", "terminal", "symlink"],
          detail: "Command line · this machine",
        },
        handler: {
          followUp: () => ({
            title: "Install polaris command",
            note: "Choose a location on this machine",
            choices: view.links.map((link) => ({
              id: link.location,
              title: link.location === "user" ? "~/.local/bin" : "/usr/local/bin",
              detail:
                link.state === "installed"
                  ? "Already installed"
                  : link.state === "conflict"
                    ? "An existing command will be kept"
                    : link.location === "system"
                      ? "Requires administrator authorization"
                      : "For your user",
              disabled: !view.available || link.state !== "absent",
              run: () => {
                openSettings("about");
                void changeCommandInstall("install", link.location);
              },
            })),
          }),
          enabled: () => !busy,
        },
      },
      ...installed.map((link): ContributedCommand => ({
        id: `command.uninstall.${link.location}`,
        title: "Uninstall polaris command",
        palette: {
          group: "app",
          keywords: ["cli", "path", "shell", "remove"],
          detail: link.path,
        },
        handler: {
          run: () => {
            void changeCommandInstall("uninstall", link.location);
            openSettings("about");
          },
          enabled: () => !busy,
        },
      })),
    ]);
  }, [commands, view, busy, openSettings]);

  const setup = commandSetupOf(state);

  if (CommandSetup.$is("Hidden")(setup)) return null;
  const { problem } = setup;
  const offerBusy = setup.busy;

  return (
    <section
      aria-label="Command line setup"
      className="px-panel border-hairline flex flex-wrap items-center gap-3 border-b py-2"
    >
      <div className="min-w-0 flex-1">
        <p className="text-body text-text-default">
          Install <code>polaris</code> command
        </p>
        <p className="text-caption text-text-subtle" role="status">
          {problem ?? "Run polaris from your terminal · ~/.local/bin"}
        </p>
      </div>
      <SettingsButton
        disabled={offerBusy}
        onClick={() => {
          openSettings("about");
          void changeCommandInstall("install", "user");
        }}
      >
        Install polaris command
      </SettingsButton>
      <SettingsButton
        variant="ghost"
        disabled={offerBusy}
        onClick={() => void dismissCommandInstall()}
      >
        Not now
      </SettingsButton>
    </section>
  );
};
