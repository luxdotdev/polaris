/**
 * Traces' sidebar (DESIGN.md, Traces → Sidebar; Paper T1, T2): the Workspace header, the
 * `Traces | Profiles` switch, then the filter well and traces under Turn kickers newest first, or
 * the Profiles; "Agents in this worktree" at the foot. While the Host is Reconnecting or Offline it
 * shows the last answer, dimmed (rule/remote-is-normal).
 */
import type { TraceFilter, TracesSnapshot } from "@polaris/protocol";
import { type Answered, answered, answerFor } from "@polaris/view-state";
import { Option } from "effect";
import { cn, SegmentedControl, Switch } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { type Loaded, useTraces } from "../data/hooks.tsx";
import { useProfiles } from "../data/profiles.tsx";
import { useProfilesUnavailable } from "../model/availability.ts";
import { publishListed } from "../model/listed.ts";
import { refreshProfile } from "../model/profile/store.ts";
import { scopedKey, sessionKey, type TracesSessionKey } from "../model/session.ts";
import { selectTrace } from "../model/store.ts";
import { ProfileList } from "./profiles/ProfileList.tsx";
import { AgentsHere } from "./sidebar/AgentsHere.tsx";
import { FilterWell } from "./sidebar/FilterWell.tsx";
import { Header } from "./sidebar/Header.tsx";
import { listedOf, traceListOf, TraceListView } from "./sidebar/listView.ts";
import { TraceList } from "./sidebar/TraceList.tsx";
import type { TracesSlotProps } from "./slots.ts";
import { SidebarTop } from "../../../shell/sidebar/WorkspaceHeader.tsx";

const Quiet = ({ children }: { readonly children: string }) => (
  <p className="text-caption text-text-subtle px-2 py-2" data-testid="traces-sidebar-quiet">
    {children}
  </p>
);

const emptyLabel = (at: TracesSessionKey, filter: TraceFilter | undefined) => {
  if (filter !== undefined) return "No traces match the filter";

  return at.scope === "self" ? "No self-traces yet" : "No traces yet";
};

/** Polaris's own Self-Traces in place of this checkout's (CONTEXT.md, Self-Trace). */
const PolarisSwitch = ({
  polaris,
}: {
  readonly polaris: NonNullable<TracesSlotProps["polaris"]>;
}) => (
  <label
    className="text-caption text-text-default flex h-6 items-center justify-between gap-2 px-1"
    data-testid="traces-polaris-switch"
  >
    <span className="min-w-0 truncate">
      Polaris <span className="text-text-subtle">· self-traces</span>
    </span>
    <Switch
      aria-label="Show Polaris's self-traces"
      checked={polaris.on}
      onCheckedChange={polaris.set}
    />
  </label>
);

const useLatestTurn = (at: TracesSessionKey) =>
  useApp((s) => s.hostModels[at.hostKey]?.sessions.get(at.sessionId)?.session.turnCount ?? null);

type SidebarView = "traces" | "profiles";

/** The checkout's recordings, kept here so the switch counts them and the open one stays fresh. */
const useSidebarProfiles = (at: TracesSessionKey) => {
  const snapshot = useProfiles(at);
  const unavailable = useProfilesUnavailable(at.hostKey);
  const profiles = snapshot.status === "ready" ? snapshot.value.profiles : null;
  const { hostKey, sessionId } = at;

  useEffect(() => {
    if (profiles !== null) refreshProfile({ hostKey, sessionId }, profiles);
  }, [hostKey, sessionId, profiles]);

  return { snapshot, unavailable, count: profiles?.length ?? 0 };
};

/** The last list read for `at`'s session and scope: a new filter keeps it, a new scope doesn't. */
const useLastList = (at: TracesSessionKey, answer: Loaded<TracesSnapshot>) => {
  const subject = sessionKey(at.hostKey, at.sessionId, at.scope);
  const last = useRef<Answered<string, TracesSnapshot> | null>(null);
  const key = scopedKey(subject);

  if (answer.status === "ready") last.current = answered(key, answer.value);

  return Option.getOrNull(answerFor(last.current, key));
};

const Body = ({
  props,
  filter,
}: {
  readonly props: TracesSlotProps;
  readonly filter: TraceFilter | undefined;
}) => {
  const { at, traceId } = props;
  const answer = useTraces(at, filter);
  const view = traceListOf({ answer, last: useLastList(at, answer) });
  const listed = listedOf(view);
  const { hostKey, sessionId, scope } = at;

  useEffect(() => {
    const key = sessionKey(hostKey, sessionId, scope);
    publishListed(key, listed);

    return () => publishListed(key, null);
  }, [hostKey, sessionId, scope, listed]);

  const latestTurn = useLatestTurn(at);

  return TraceListView.$match(view, {
    Reading: () => (
      <p className="text-caption text-text-subtle px-2 py-2" data-testid="traces-sidebar-reading">
        Reading traces…
      </p>
    ),
    Failed: ({ error }) => <Quiet>{error.message}</Quiet>,
    Empty: () => <Quiet>{emptyLabel(at, filter)}</Quiet>,
    Rows: ({ traces, total, failure }) => (
      <>
        {failure === null ? null : (
          <p
            className="text-caption text-text-subtle px-2 py-2"
            data-testid="traces-sidebar-failed"
          >
            {failure.message}
          </p>
        )}
        <TraceList
          at={at}
          traces={traces}
          openId={traceId}
          latestTurn={latestTurn}
          onOpen={(id) => selectTrace(at, id)}
        />
        {total > traces.length ? (
          <Quiet>{`The newest ${traces.length} of ${total}; filter to find older ones`}</Quiet>
        ) : null}
      </>
    ),
  });
};

export const TracesSidebar = (props: TracesSlotProps) => {
  const [filter, setFilter] = useState<TraceFilter | undefined>(undefined);
  const [view, setView] = useState<SidebarView>("traces");
  const profiles = useSidebarProfiles(props.at);
  const latestTurn = useLatestTurn(props.at);

  const connected = useApp(
    (s) => s.hosts.find((h) => h.key === props.hostKey)?.status.state === "connected"
  );

  return (
    <aside
      aria-label="Traces"
      data-testid="traces-sidebar"
      className="flex min-h-0 w-[270px] flex-1 flex-col"
    >
      <SidebarTop>
        <Header {...props} />
        {props.polaris === undefined ? null : <PolarisSwitch polaris={props.polaris} />}
        <SegmentedControl<SidebarView>
          aria-label="Traces or profiles"
          variant="fill"
          value={view}
          onValueChange={setView}
          options={[
            { value: "traces", label: "Traces" },
            {
              value: "profiles",
              label: "Profiles",
              badge:
                profiles.count === 0 ? undefined : (
                  <span className="text-micro text-text-subtle tabular font-normal">
                    {profiles.count}
                  </span>
                ),
            },
          ]}
        />
        {/* Hidden, not unmounted, so its words and the filter they made survive the switch. */}
        <div hidden={view !== "traces"}>
          <FilterWell onFilter={setFilter} />
        </div>
      </SidebarTop>
      <div
        className={cn(
          "px-panel flex min-h-0 flex-1 flex-col overflow-y-auto pb-2",
          !connected && "opacity-(--opacity-dimmed)"
        )}
        data-testid="traces-sidebar-body"
      >
        {view === "traces" ? (
          <Body props={props} filter={filter} />
        ) : (
          <ProfileList
            at={props.at}
            traceId={props.traceId}
            snapshot={profiles.snapshot}
            unavailable={profiles.unavailable}
            latestTurn={latestTurn}
          />
        )}
      </div>
      <AgentsHere at={props.at} />
    </aside>
  );
};
