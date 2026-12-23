/**
 * The main slot (DESIGN.md, Traces → Waterfall, Service map): the open trace as the waterfall,
 * Table or Service map under their toolbar. Selecting a span sets the selection the span panel
 * reads (model/store.ts); the view is kept per Agent Session (model/mainView.ts).
 */
import type { TraceDetail } from "@polaris/protocol";
import { EmptyState, PixelAlertIcon, PixelHourglassIcon } from "@polaris/ui";
import { useCallback, useLayoutEffect, useMemo } from "react";
import { useTrace } from "../data/hooks.tsx";
import { type MainView, setMainView, useMainView } from "../model/mainView.ts";
import { useListedVersion } from "../model/listed.ts";
import { publishOpenTrace } from "../model/openTrace.ts";
import { openTraceNs } from "../model/profile/openTrace.ts";
import { overlap } from "../model/profile/overlap.ts";
import { useProfileSelection } from "../model/profile/store.ts";
import { sessionKey, type TracesSessionKey } from "../model/session.ts";
import { selectSpan } from "../model/store.ts";
import { ServiceMap } from "./map/ServiceMap.tsx";
import type { TracesSlotProps } from "./slots.ts";
import { TableView } from "./waterfall/TableView.tsx";
import { Toolbar } from "./waterfall/Toolbar.tsx";
import { useTraceView } from "./waterfall/useTraceView.ts";
import { Waterfall } from "./waterfall/Waterfall.tsx";
import { NoTraceView } from "./workbench.ts";

const Shown = ({
  at,
  detail,
  spanId,
  view,
  onView,
}: {
  readonly at: TracesSessionKey;
  readonly detail: TraceDetail;
  readonly spanId: string | null;
  readonly view: MainView;
  readonly onView: (view: MainView) => void;
}) => {
  const trace = useTraceView(detail);
  const { hostKey, sessionId, scope } = at;
  const { profile } = useProfileSelection(at);

  const mark = useMemo(() => {
    if (profile === null) return null;
    const { startNs, endNs } = openTraceNs(detail);

    return overlap(profile, startNs, endNs)?.stretch ?? null;
  }, [profile, detail]);

  const onSelect = useCallback(
    (id: string | null) => selectSpan(sessionKey(hostKey, sessionId, scope), id),
    [hostKey, sessionId, scope]
  );

  const onOpenSpan = useCallback(
    (id: string) => {
      setMainView({ hostKey, sessionId }, "waterfall");
      selectSpan(sessionKey(hostKey, sessionId, scope), id);
    },
    [hostKey, sessionId, scope]
  );

  // Clipped: in a narrow window the span panel leaves less room than the ruler and toolbar need.
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-clip"
      data-testid="traces-main"
      data-view={view}
    >
      <Toolbar view={view} onView={onView} trace={trace} />
      {view === "waterfall" ? (
        <Waterfall trace={trace} mark={mark} spanId={spanId} onSelect={onSelect} />
      ) : null}
      {view === "table" ? <TableView trace={trace} spanId={spanId} onSelect={onSelect} /> : null}
      {view === "map" ? <ServiceMap trace={trace} onOpenSpan={onOpenSpan} /> : null}
    </div>
  );
};

const Centered = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="grid min-h-0 flex-1 place-items-center" data-testid="traces-main">
    {children}
  </div>
);

const Open = ({
  at,
  traceId,
  spanId,
  view,
  onView,
}: {
  readonly at: TracesSessionKey;
  readonly traceId: string;
  readonly spanId: string | null;
  readonly view: MainView;
  readonly onView: (view: MainView) => void;
}) => {
  const loaded = useTrace(at, traceId, useListedVersion(at, traceId));
  const detail = loaded.status === "ready" ? loaded.value : null;

  const { hostKey, sessionId, scope } = at;

  // Before paint, so the trace bar and span panel never draw a frame without the open trace.
  useLayoutEffect(() => {
    const key = sessionKey(hostKey, sessionId, scope);
    publishOpenTrace(key, detail);

    return () => publishOpenTrace(key, null);
  }, [hostKey, sessionId, scope, detail]);

  if (loaded.status === "loading") return <Centered>{null}</Centered>;

  if (loaded.status === "failed")
    return (
      <Centered>
        <EmptyState
          icon={<PixelAlertIcon size={24} className="text-text-strong" />}
          title={loaded.error.message}
          fact={loaded.error.fix ?? "Choose another trace in the sidebar"}
        />
      </Centered>
    );

  return (
    <Shown
      key={loaded.value.summary.id}
      at={at}
      detail={loaded.value}
      spanId={spanId}
      view={view}
      onView={onView}
    />
  );
};

const noTraceCopy = (none: NoTraceView) =>
  NoTraceView.$match(none, {
    Reading: () => ({ title: "Reading traces…", fact: "The list shows in the sidebar once read" }),
    NoneYet: ({ self }) =>
      self
        ? { title: "No self-traces yet", fact: "Polaris’s own work sends its traces here" }
        : {
            title: "No traces yet",
            fact: "Code run in this agent session's checkout sends its traces here",
          },
    NotOpen: () => ({ title: "No trace open", fact: "Choose a trace in the sidebar" }),
    Failed: ({ error }) => ({
      title: error.message,
      fact: error.fix ?? "Traces show again once they can be read",
    }),
  });

const NoTrace = ({ none }: { readonly none: NoTraceView }) => {
  const { title, fact } = noTraceCopy(none);

  return (
    <Centered>
      <EmptyState
        icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
        title={title}
        fact={fact}
      />
    </Centered>
  );
};

export const TraceMain = ({
  at,
  traceId,
  spanId,
  none,
}: TracesSlotProps & { readonly none: NoTraceView }) => {
  const view = useMainView(at);
  const { hostKey, sessionId } = at;

  const onView = useCallback(
    (next: MainView) => setMainView({ hostKey, sessionId }, next),
    [hostKey, sessionId]
  );

  if (traceId === null) return <NoTrace none={none} />;

  return <Open at={at} traceId={traceId} spanId={spanId} view={view} onView={onView} />;
};
