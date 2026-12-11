/**
 * A booted Simulator on screen: `simulator.attach` holds the hub up and gives its port and
 * token; U1's stream draws the frames. Unmounting detaches, so the Daemon can go idle.
 */
import type { SessionId, Simulator } from "@polaris/protocol";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { polaris } from "../../bridge.ts";
import { SimulatorStream, type SimulatorStreamHandle } from "../SimulatorStream.tsx";
import { bridgeTransport } from "../transport.ts";
import { type Attach, liveViewOf, LiveView, type Reported, statusAt } from "./liveView.ts";
import { EmptyBezel, Failed, Spinner } from "./states.tsx";

/** The bezel's width around a live frame. */
const BEZEL = 8;

/** Holds the attach open while mounted; a clean end (a dropped connection) attaches again. */
const useAttach = (hostKey: string, sessionId: SessionId, id: string, epoch: number) => {
  const [attach, setAttach] = useState<Attach>({ kind: "starting" });

  useEffect(() => {
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const open = () => {
      stop = polaris().subscribe(
        "simulator.attach",
        { hostKey, sessionId, id },
        {
          items: (items) => {
            const last = items.at(-1);

            if (last !== undefined)
              setAttach({ kind: "attached", port: last.port, token: last.token });
          },
          end: (error) => {
            if (disposed) return;

            if (error !== undefined && error !== null) {
              setAttach({ kind: "failed", detail: error.message });

              return;
            }

            timer = setTimeout(open, 1000);
          },
        }
      );
    };

    // A restart (a new epoch) keeps the old attach on screen until the fresh `Attached`.
    setAttach((was) => (was.kind === "failed" ? { kind: "starting" } : was));
    open();

    return () => {
      disposed = true;
      clearTimeout(timer);
      stop?.();
    };
  }, [hostKey, sessionId, id, epoch]);

  return attach;
};

export interface LiveSimulatorProps {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly hostLabel: string;
  readonly local: boolean;
  readonly device: Simulator;
  /** Bumped by Restart: attach again once the hub is back. */
  readonly epoch: number;
  readonly restarting: boolean;
  readonly onRestart: () => void;
  /** The stream's live state, for the toolbar; false while starting, reconnecting or failed. */
  readonly onLive: (live: boolean) => void;
  /** A fresh `Attached` came: a restart is over. */
  readonly onAttached: () => void;
  readonly streamRef: RefObject<SimulatorStreamHandle | null>;
}

/** Over the dimmed last frame while the stream comes back (DESIGN.md, Streaming, Restarting). */
const Reconnecting = ({ device }: { readonly device: string }) => (
  <div
    className="border-hairline bg-surface-sunken text-caption absolute inset-x-0 top-0 z-10 flex h-7 items-center gap-2 border-b px-3"
    role="status"
    data-testid="simulator-reconnecting"
  >
    <Spinner className="text-text-subtle" />
    <span className="text-text-default truncate">Reconnecting to {device}</span>
    <span className="text-text-subtle shrink-0">It keeps running</span>
  </div>
);

export const LiveSimulator = ({
  hostKey,
  sessionId,
  hostLabel,
  local,
  device,
  epoch,
  restarting,
  onRestart,
  onLive,
  onAttached,
  streamRef,
}: LiveSimulatorProps) => {
  const attach = useAttach(hostKey, sessionId, device.id, epoch);
  const [reported, setReported] = useState<Reported | null>(null);
  const status = statusAt(reported, epoch);
  const transport = useState(() => bridgeTransport(hostKey, local))[0];
  const port = attach.kind === "attached" ? attach.port : null;
  const token = attach.kind === "attached" ? attach.token : null;

  const report = useRef({ onAttached, onLive });

  report.current = { onAttached, onLive };

  // A new port or token is a fresh Attached: the end of a restart.
  useEffect(() => {
    if (port !== null) report.current.onAttached();
  }, [port, token]);

  const live = status?.phase === "live" && !restarting;

  useEffect(() => {
    report.current.onLive(live);
  }, [live]);
  useEffect(() => () => report.current.onLive(false), []);

  const painted = status?.screen != null;

  const view = liveViewOf({
    attach,
    phase: status?.phase ?? null,
    detail: status?.detail ?? null,
    painted,
    restarting,
  });

  return LiveView.$match(view, {
    Failed: ({ detail }) => (
      <Failed hostLabel={hostLabel} device={device.name} detail={detail} onRestart={onRestart} />
    ),
    Starting: () => (
      <EmptyBezel
        busy
        title={`Starting Simulators on ${hostLabel}`}
        fact={`Then connecting to ${device.name}`}
      />
    ),
    Streaming: ({ port: hubPort, token: hubToken, reconnecting }) => (
      <Streaming
        reconnecting={reconnecting}
        painted={painted}
        device={device}
        hostLabel={hostLabel}
      >
        <SimulatorStream
          ref={streamRef}
          target={{ port: hubPort, token: hubToken, id: device.id, platform: device.platform }}
          transport={transport}
          label={device.name}
          bezel={BEZEL}
          onStatus={(next) => setReported({ epoch, status: next })}
        />
      </Streaming>
    ),
  });
};

const Streaming = ({
  reconnecting,
  painted,
  device,
  hostLabel,
  children,
}: {
  readonly reconnecting: boolean;
  readonly painted: boolean;
  readonly device: Simulator;
  readonly hostLabel: string;
  readonly children: ReactNode;
}) => (
  <div className="relative flex min-h-0 flex-1 flex-col" data-testid="simulator-live">
    {reconnecting ? <Reconnecting device={device.name} /> : null}
    <div className="relative min-h-0 flex-1 p-4">
      <div className={reconnecting ? "h-full w-full opacity-45" : "h-full w-full"}>{children}</div>
      {painted ? null : (
        <div className="absolute inset-0 flex">
          <EmptyBezel
            busy
            title={`Connecting to ${device.name}`}
            fact={`${device.osVersion} · ${hostLabel}`}
          />
        </div>
      )}
    </div>
  </div>
);
