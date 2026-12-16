/**
 * A terminal inline in a page rather than in the drawer: Settings → Harnesses and Settings →
 * Reviewer run a Harness's sign-in (`signInArgv`) under its host row. It opens on the Host's
 * home, reports the exit, and closes the Daemon terminal on unmount. Its run is `harnessRun.ts`.
 */
import type { TerminalId } from "@polaris/protocol";
import { Button, IconButton, CloseIcon } from "@polaris/ui";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { sensitive } from "../../../../shared/inspectionView.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { loaded } from "../loaded.ts";
import { onTerminalStatus } from "../store.ts";
import {
  forgetHarnessRun,
  harnessRun,
  type HarnessRunPhase,
  type HarnessRunSnapshot,
  stepHarnessRun,
  useHarnessRun,
} from "./harnessRun.ts";
import { TerminalSurface } from "./TerminalSurface.tsx";

export interface HarnessTerminalProps {
  readonly hostKey: string;
  readonly argv: ReadonlyArray<string>;
  readonly onExit: (code: number | null) => void;
  readonly onClose: () => void;
}

const INITIAL = { cols: 100, rows: 16 };

export const WAITING_FOR_HOST = "Waiting for the Host to connect…";

/** Never says the command stopped: its close reaches the Host only once it reconnects (V-343). */
export const HOST_LOST = "The Host disconnected during this sign-in.";

/** What each phase shows; a Record over the phases, so a new one must be added here. */
const SHOWS: Record<
  HarnessRunPhase,
  (run: HarnessRunSnapshot) => { readonly surface: boolean; readonly line: string | null }
> = {
  waiting: () => ({ surface: false, line: null }),
  opening: () => ({ surface: false, line: null }),
  live: () => ({ surface: true, line: null }),
  exited: (run) => ({ surface: true, line: run.context.ended }),
  failed: (run) => ({ surface: false, line: run.context.ended }),
  lost: () => ({ surface: false, line: HOST_LOST }),
};

/** The frame, from the run alone: `surface` renders the run's terminal. */
export const HarnessTerminalView = ({
  run,
  argv,
  surface,
  onRunAgain,
  onClose,
}: {
  readonly run: HarnessRunSnapshot;
  readonly argv: ReadonlyArray<string>;
  readonly surface: (terminalId: TerminalId) => ReactNode;
  readonly onRunAgain: () => void;
  readonly onClose: () => void;
}) => {
  const shows = SHOWS[run.value](run);
  const { terminalId } = run.context;

  return (
    <div
      className="border-hairline bg-panel rounded-row flex h-72 flex-col overflow-hidden border"
      data-testid="harness-terminal"
      data-phase={run.value}
    >
      <div className="border-hairline flex h-8 shrink-0 items-center gap-2 border-b pr-1 pl-3">
        <span className="text-code-inline text-text-subtle min-w-0 flex-1 truncate font-mono">
          {argv.join(" ")}
        </span>
        <IconButton size="sm" label="Close" icon={<CloseIcon size={12} />} onClick={onClose} />
      </div>
      {/* A sign-in prints codes and links: the output is never read into an outline. */}
      <div className="flex min-h-0 flex-1 flex-col" {...sensitive}>
        {shows.surface && terminalId !== null ? surface(terminalId) : null}
      </div>
      {run.value === "waiting" ? (
        <p className="text-caption text-text-subtle border-hairline border-t px-3 py-2.5">
          {WAITING_FOR_HOST}
        </p>
      ) : null}
      {shows.line === null ? null : (
        <div className="border-hairline bg-surface-sunken flex h-9 shrink-0 items-center gap-3 border-t px-3">
          <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">
            {shows.line}
          </span>
          <Button size="sm" onClick={onRunAgain}>
            Run again
          </Button>
        </div>
      )}
    </div>
  );
};

/** Main sends a close the Host can't take now once it reconnects (`main/ipc/terminalClose.ts`). */
const close = (hostKey: string, terminalId: TerminalId) =>
  void polaris().request("terminal.close", { hostKey, terminalId });

/** Opens the run's terminal while it is opening; the cleanup closes whatever this run opened. */
const useOpen = (
  key: string,
  hostKey: string,
  homeDir: string | undefined,
  argv: string,
  onExit: (code: number | null) => void
) => {
  const exited = useRef(onExit);
  const home = useRef(homeDir);
  const run = useHarnessRun(key).context.run;
  const connected = homeDir !== undefined;

  useLayoutEffect(() => {
    home.current = homeDir;
    exited.current = onExit;
  });

  useEffect(() => {
    const cwd = home.current;
    const now = harnessRun(key);

    // Opens only for the run this render saw: a run started since gets its own pass.
    if (cwd === undefined || now.value !== "opening" || now.context.run !== run) return undefined;
    let id: TerminalId | null = null;
    let off: () => void = () => undefined;
    let live = true;

    void polaris()
      .request("terminal.open", { hostKey, cwd, argv: argv.split("\u0000"), ...INITIAL })
      .then((result) => {
        if (!result.ok) {
          if (live) stepHarnessRun(key, { type: "openFailed", run, message: result.error.message });

          return;
        }

        const opened = result.value.terminalId;

        if (!live || !stepHarnessRun(key, { type: "opened", run, terminalId: opened }).handled) {
          close(hostKey, opened);

          return;
        }

        id = opened;
        off = onTerminalStatus(opened, (status) => {
          const step = stepHarnessRun(key, { type: "status", terminalId: opened, status });

          if (step.exited !== undefined) exited.current(step.exited);
        });
      });

    return () => {
      live = false;
      off();

      if (id !== null) {
        loaded.runtime?.disposeTerminal(hostKey, id);
        close(hostKey, id);
      }
    };
  }, [key, hostKey, connected, argv, run]);
};

/** Whether focus is still where the click left it: nothing else took it while the run opened. */
const focusStayed = (atClick: Element | null) => {
  const now = document.activeElement;

  return now === null || now === document.body || now === atClick;
};

/** The client keeps `status.host` across a disconnect: only a connected Host's home counts. */
const connectedHome = (host: HostView | undefined) =>
  host?.status.state === "connected" ? host.status.host?.homeDir : undefined;

export const HarnessTerminal = ({ hostKey, argv, onExit, onClose }: HarnessTerminalProps) => {
  const homeDir = useApp((s) => connectedHome(s.hosts.find((h) => h.key === hostKey)));
  const command = argv.join("\u0000");
  // Each mount, Host and command is its own run: a new one never inherits an old terminal.
  const key = `${useId()}\u0000${hostKey}\u0000${command}`;
  const run = useHarnessRun(key);
  const mounted = useRef(false);
  // What had focus when the user's click started this run: the open takes focus only from it.
  const atClick = useRef<Element | null>(null);

  useOpen(key, hostKey, homeDir, command, onExit);

  useLayoutEffect(() => {
    // Mounting is the Sign in click; a Host that connects later is not one.
    const clicked = !mounted.current;
    mounted.current = true;

    if (clicked) atClick.current = document.activeElement;
    stepHarnessRun(key, homeDir === undefined ? { type: "away" } : { type: "home", clicked });
  }, [key, homeDir]);

  useEffect(() => {
    return () => forgetHarnessRun(key);
  }, [key]);

  return (
    <HarnessTerminalView
      run={run}
      argv={argv}
      surface={(terminalId) => (
        <TerminalSurface
          key={terminalId}
          hostKey={hostKey}
          terminalId={terminalId}
          autoFocus={() => harnessRun(key).context.clicked && focusStayed(atClick.current)}
        />
      )}
      onRunAgain={() => {
        atClick.current = document.activeElement;
        stepHarnessRun(key, { type: "runAgain" });
      }}
      onClose={onClose}
    />
  );
};
