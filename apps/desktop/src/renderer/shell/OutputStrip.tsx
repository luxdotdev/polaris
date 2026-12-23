/**
 * Output collapsed in a narrow window (DESIGN.md, Output, Narrow windows): a 44px strip of ways
 * into the overlay, so Intent keeps its room. The rail's facts wait for a wider window; the dot
 * an agent leaves on its Browser or Simulator stays.
 */
import type { SessionId } from "@polaris/protocol";
import {
  ChatIcon,
  ChevronLeftIcon,
  GlobeIcon,
  hueVar,
  IconButton,
  MobileIcon,
  Panel,
  TerminalIcon,
  type TintHue,
} from "@polaris/ui";
import { type ReactNode, useEffect } from "react";
import { hasClientCapability } from "../features/bridge.ts";
import { useBrowserUi } from "../features/browser/index.ts";
import {
  ChangesIcon,
  openChanges,
  pickBrowser,
  pickSimulator,
  showAside,
  showHint,
  showOutput,
  STRIP_WIDTH,
  useAsideTabVisible,
  useSimulatorTab,
} from "../features/session/index.ts";
import { useSimulatorUi } from "../features/simulator/index.ts";
import { toggleHint, useTerminalDock } from "../features/terminal/index.ts";
import { sessionKey } from "../store/store.ts";
import { useApp } from "./hooks.ts";

export interface OutputStripProps {
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly sessionId: SessionId;
}

/** Toasts clear the strip, as they clear the rail. */
const useToastInset = () =>
  useEffect(() => {
    const root = document.documentElement.style;

    root.setProperty("--toast-inset-right", `${STRIP_WIDTH + 16}px`);

    return () => {
      root.removeProperty("--toast-inset-right");
    };
  }, []);

const Tool = ({
  label,
  icon,
  onOpen,
  dot = null,
  testId,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onOpen: () => void;
  /** The Harness's hue while an agent's news waits here. */
  readonly dot?: TintHue | null;
  readonly testId: string;
}) => (
  <span className="relative">
    <IconButton label={label} icon={icon} onClick={onOpen} data-testid={testId} />
    {dot === null ? null : (
      <span
        aria-hidden
        className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full"
        style={{ backgroundColor: hueVar(dot) }}
        data-testid={`${testId}-dot`}
      />
    )}
  </span>
);

const TerminalButton = ({ hostKey, workspaceId }: Omit<OutputStripProps, "sessionId">) => {
  const { toggle } = useTerminalDock(hostKey, workspaceId, true);

  return (
    <IconButton
      label="Terminal"
      shortcut={toggleHint()}
      icon={<TerminalIcon size={14} />}
      onClick={toggle}
      data-testid="terminal-toggle"
    />
  );
};

export const OutputStrip = ({ hostKey, workspaceId, sessionId }: OutputStripProps) => {
  const key = sessionKey(hostKey, sessionId);
  const harness = useApp((s) => s.sessions[key]?.session?.harness) ?? "starlight";
  const browser = useBrowserUi(key);
  const simulator = useSimulatorUi(key);
  const simulatorHere = useSimulatorTab(hostKey);
  const aside = useAsideTabVisible(hostKey, sessionId);
  const show = () => showOutput({ hostKey, workspaceId }, sessionId);

  useToastInset();

  return (
    <Panel asChild className="mb-2 shrink-0 items-center" style={{ width: STRIP_WIDTH }}>
      {/* Takes the focus a closing overlay gives back; a button would pop its tooltip. */}
      <section
        aria-label="Output"
        tabIndex={-1}
        className="focus:outline-none"
        data-testid="output-strip"
      >
        <div className="flex h-11 shrink-0 items-center">
          <IconButton
            label="Show output"
            shortcut={showHint()}
            icon={<ChevronLeftIcon size={14} />}
            onClick={show}
          />
        </div>
        <div className="border-hairline flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto border-t py-2">
          <Tool
            label="Changes"
            icon={<ChangesIcon />}
            onOpen={() => openChanges(hostKey, sessionId)}
            testId="output-strip-changes"
          />
          {hasClientCapability("browser") ? (
            <Tool
              label={browser.dot ? "Browser · an agent opened a tab" : "Browser"}
              icon={<GlobeIcon size={14} />}
              onOpen={() => {
                pickBrowser(hostKey, sessionId);
                show();
              }}
              dot={browser.dot ? harness : null}
              testId="output-strip-browser"
            />
          ) : null}
          {simulatorHere ? (
            <Tool
              label={simulator.dot ? "Simulator · an agent opened a Simulator" : "Simulator"}
              icon={<MobileIcon size={14} />}
              onOpen={() => {
                pickSimulator(hostKey, sessionId);
                show();
              }}
              dot={simulator.dot ? harness : null}
              testId="output-strip-simulator"
            />
          ) : null}
          {aside ? (
            <Tool
              label="Aside"
              icon={<ChatIcon size={14} />}
              onOpen={() => showAside(hostKey, sessionId)}
              testId="output-strip-aside"
            />
          ) : null}
        </div>
        {hasClientCapability("terminal") ? (
          <div className="border-hairline flex w-full shrink-0 justify-center border-t py-2">
            <TerminalButton hostKey={hostKey} workspaceId={workspaceId} />
          </div>
        ) : null}
      </section>
    </Panel>
  );
};
