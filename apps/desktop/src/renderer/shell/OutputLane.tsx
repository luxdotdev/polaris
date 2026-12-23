/**
 * The Output lane right of Intent (DESIGN.md, Output): the 240px rail while
 * collapsed, else the panel, resizable from its left edge. In a narrow window
 * they are a 44px strip and an overlay over Intent (`useOutputLane.ts`).
 * Opening slides the panel in on `transform` only; Reduce Motion makes it instant.
 */
import type { SessionId } from "@polaris/protocol";
import { cn, Panel } from "@polaris/ui";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useRef,
} from "react";
import { slots } from "../app/slots.tsx";
import {
  clampOverlay,
  clampWidth,
  defaultOverlayWidth,
  defaultWidth,
  hideOutput,
  KEY_STEP,
  OutputView,
  overlayCss,
  RAIL_WIDTH,
  setOutputWidth,
  STRIP_WIDTH,
  useOutputWidth,
  widthCss,
} from "../features/session/index.ts";
import { TerminalDock } from "../features/terminal/index.ts";
import { hasClientCapability } from "../features/bridge.ts";
import { useBrowserFeed } from "../features/browser/index.ts";
import { onAgentSimulator, onAgentTab } from "../features/session/index.ts";
import { useSimulatorFeed } from "../features/simulator/index.ts";
import { useApp } from "./hooks.ts";
import { OutputStrip } from "./OutputStrip.tsx";

export interface OutputLaneProps {
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly sessionId: SessionId;
  readonly view: OutputView;
  /** Intent and Output together: the panel's width is measured against it. */
  readonly lane: RefObject<HTMLDivElement | null>;
  /** The open panel, for the lane to focus when it covers Intent. */
  readonly panel: RefObject<HTMLDivElement | null>;
}

/** True for the render that opens the panel in the same session, until it closes again. */
const useSlideIn = (key: string, shown: boolean) => {
  const last = useRef({ key, shown });
  const sliding = useRef<string | null>(null);

  if (shown && !last.current.shown && last.current.key === key) sliding.current = key;

  if (!shown) sliding.current = null;
  last.current = { key, shown };

  return shown && sliding.current === key;
};

/** The edge is on the panel's left: ← widens it, → narrows it. */
const STEPS = new Map([
  ["ArrowLeft", KEY_STEP],
  ["ArrowRight", -KEY_STEP],
]);

const ResizeEdge = ({
  lane,
  over,
}: {
  readonly lane: RefObject<HTMLDivElement | null>;
  readonly over: boolean;
}) => {
  const width = useOutputWidth();
  const clamp = over ? clampOverlay : clampWidth;
  const initial = over ? defaultOverlayWidth : defaultWidth;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const box = lane.current?.getBoundingClientRect();

    if (box === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);

    const move = (e: globalThis.PointerEvent) =>
      setOutputWidth(clamp(box.right - e.clientX, box.width));

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const available = lane.current?.getBoundingClientRect().width;
    const step = STEPS.get(event.key) ?? 0;

    if (available === undefined || step === 0) return;
    event.preventDefault();
    setOutputWidth(clamp((width ?? initial(available)) + step, available));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize output"
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setOutputWidth(null)}
      className="absolute inset-y-0 -left-2 z-10 w-2 cursor-col-resize focus-visible:outline-none"
      data-testid="output-resize"
    />
  );
};

/** Escape in a field or a terminal is theirs; a menu or pane that took it says so. */
const leavesOverlay = (event: KeyboardEvent) =>
  event.key === "Escape" &&
  !event.defaultPrevented &&
  !(
    event.target instanceof Element &&
    event.target.closest("input, textarea, select, [contenteditable='true']") !== null
  );

/** How far right the panel starts as it slides in: all but the rail, or strip, it opens from. */
interface SlideStyle extends CSSProperties {
  readonly "--output-from": string;
}

const Open = ({ hostKey, workspaceId, sessionId, lane, panel, over, slide }: OpenProps) => {
  const width = useOutputWidth();
  const hide = () => hideOutput({ hostKey, workspaceId }, sessionId);

  const style: SlideStyle = { "--output-from": `${over ? STRIP_WIDTH : RAIL_WIDTH}px` };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!over || !leavesOverlay(event)) return;
    event.preventDefault();
    hide();
  };

  return (
    <>
      {over ? (
        <>
          {/* The strip's place, kept so Intent doesn't reflow under the overlay. */}
          <div className="shrink-0" style={{ width: STRIP_WIDTH }} />
          <div
            aria-hidden
            onClick={hide}
            className={cn(
              "bg-scrim absolute inset-x-0 top-0 bottom-2 z-30 rounded-[18px]",
              slide && "animate-in fade-in-0 duration-200 ease-out"
            )}
            data-testid="output-scrim"
          />
        </>
      ) : null}
      {/* One element in both layouts, so resizing the window keeps the panel's scroll and terminal. */}
      <div
        role="presentation"
        className={cn(
          "flex flex-col",
          over ? "absolute top-0 right-0 bottom-2 z-30" : "relative mb-2 shrink-0"
        )}
        style={{ width: over ? overlayCss(width) : widthCss(width) }}
        onKeyDown={onKeyDown}
      >
        <ResizeEdge lane={lane} over={over} />
        <Panel
          asChild
          className={cn(
            "flex-1 focus:outline-none",
            over && "shadow-float",
            slide && "output-slide-in"
          )}
          style={style}
          data-over={over ? "" : undefined}
          data-testid="output-panel"
        >
          <div ref={panel} tabIndex={-1}>
            <TerminalDock hostKey={hostKey} workspaceId={workspaceId} tuckable>
              <slots.SessionOutput hostKey={hostKey} sessionId={sessionId} />
            </TerminalDock>
          </div>
        </Panel>
      </div>
    </>
  );
};

interface OpenProps extends Omit<OutputLaneProps, "view"> {
  /** Over Intent, in a narrow window. */
  readonly over: boolean;
  readonly slide: boolean;
}

export const OutputLane = ({ view, ...props }: OutputLaneProps) => {
  const { hostKey, workspaceId, sessionId } = props;
  const shown = OutputView.$is("Column")(view) || OutputView.$is("Overlay")(view);
  const slide = useSlideIn(`${hostKey}\u0000${sessionId}`, shown);

  useBrowserFeed(hostKey, sessionId, () => onAgentTab({ hostKey, workspaceId }, sessionId));

  const simulatorCapable = useApp(
    (s) =>
      hasClientCapability("simulator") &&
      (s.hosts.find((h) => h.key === hostKey)?.status.capabilities.includes("simulator") ?? false)
  );

  useSimulatorFeed(hostKey, sessionId, `${hostKey}\u0000${sessionId}`, simulatorCapable, () =>
    onAgentSimulator({ hostKey, workspaceId }, sessionId)
  );

  if (shown) return <Open {...props} over={OutputView.$is("Overlay")(view)} slide={slide} />;

  if (OutputView.$is("Strip")(view))
    return <OutputStrip hostKey={hostKey} workspaceId={workspaceId} sessionId={sessionId} />;

  return (
    <Panel className="mb-2 shrink-0" style={{ width: RAIL_WIDTH }}>
      <TerminalDock hostKey={hostKey} workspaceId={workspaceId} tuckable>
        <slots.OutputRail hostKey={hostKey} sessionId={sessionId} />
      </TerminalDock>
    </Panel>
  );
};
