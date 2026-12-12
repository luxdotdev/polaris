/**
 * Hosts one xterm instance: mounts it, fits it to the box, focuses it when
 * asked. The runtime (xterm and its WebGL renderer) loads on first use.
 */
import { lazy, Suspense, useEffect, useRef } from "react";
import { useConnection } from "../../../shell/hooks.ts";

export interface TerminalSurfaceProps {
  readonly hostKey: string;
  readonly terminalId: string;
  /** Asked once the terminal has mounted, which may be well after the click that opened it. */
  readonly autoFocus: () => boolean;
}

const runtime = () => import("../runtime.ts");

const CompletionLayer = lazy(() =>
  import("../completion/CompletionLayer.tsx").then((m) => ({ default: m.CompletionLayer }))
);

export const TerminalSurface = ({ hostKey, terminalId, autoFocus }: TerminalSurfaceProps) => {
  const { store } = useConnection();
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef(autoFocus);

  useEffect(() => {
    focus.current = autoFocus;
  });

  useEffect(() => {
    const element = box.current;

    if (element === null) return undefined;
    let cleanup: (() => void) | null = null;
    let cancelled = false;

    void runtime().then(({ fitTerminal, focusTerminal, mountTerminal }) => {
      if (cancelled) return;

      const unmount = mountTerminal(
        element,
        hostKey,
        terminalId,
        () =>
          store.getState().hosts.find((host) => host.key === hostKey)?.status.host?.hostname ?? null
      );

      let frame = 0;

      // Fit once per frame at most while the drawer is dragged.
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => fitTerminal(hostKey, terminalId));
      });

      observer.observe(element);

      if (focus.current()) focusTerminal(hostKey, terminalId);

      cleanup = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        unmount();
      };
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [hostKey, terminalId, store]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-hidden py-1.5 pl-3"
        data-testid="terminal-surface"
        data-terminal-id={terminalId}
      />
      <Suspense fallback={null}>
        <CompletionLayer hostKey={hostKey} terminalId={terminalId} surface={box} />
      </Suspense>
    </div>
  );
};
