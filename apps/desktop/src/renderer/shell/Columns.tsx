/**
 * Intent (the rest) and Output (a rail, or a resizable panel) for the selected session, or one pane
 * spanning both for a new session or an empty Workspace. Features fill them
 * through the slots in app/slots.tsx.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import type { SharedSessionRef } from "../routes/selection.ts";
import { Panel } from "@polaris/ui";
import { slots } from "../app/slots.tsx";
import { HostStage } from "../features/empty/index.ts";
import { useStage, WaitingStage } from "../features/onboarding/index.ts";
import { PaneTerminal } from "../features/terminal/index.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { useApp, useSelection, useShellActions } from "./hooks.ts";
import { OutputLane } from "./OutputLane.tsx";
import { useOutputLane } from "./useOutputLane.ts";
import { hasClientCapability } from "../features/bridge.ts";
import { InDesktopApp } from "../features/desktop-only/InDesktopApp.tsx";

/** One panel spanning Intent and Output, ending 8px above the window's foot. */
const Pane = ({ children }: { readonly children: React.ReactNode }) => (
  <Panel asChild className="mb-2 min-w-0 flex-1">
    <section>{children}</section>
  </Panel>
);

/** A Workspace's pane with its terminal card rising under it, as in the Editor. */
const WorkspacePane = ({
  hostKey,
  workspaceId,
  children,
}: {
  readonly hostKey: string;
  readonly workspaceId: string;
  readonly children: React.ReactNode;
}) => (
  <section className="mb-2 flex min-h-0 min-w-0 flex-1">
    <PaneTerminal hostKey={hostKey} workspaceId={workspaceId}>
      {children}
    </PaneTerminal>
  </section>
);

interface LaneProps {
  readonly hostKey: string;
  /** Null until a shared session says which Workspace it is in: no Output yet. */
  readonly workspaceId: string | null;
  readonly sessionId: SessionId;
}

/** Intent and Output; under Output's overlay Intent takes no focus or clicks. */
const SessionColumns = ({ hostKey, workspaceId, sessionId }: LaneProps) => {
  const { lane, panel, view, covering } = useOutputLane(hostKey, workspaceId ?? "", sessionId);

  return (
    <div ref={lane} className="relative isolate flex min-w-0 flex-1 gap-2">
      <Panel asChild className="mb-2 min-w-[320px] flex-1">
        <section aria-label="Intent" inert={covering && workspaceId !== null}>
          <slots.SessionIntent hostKey={hostKey} sessionId={sessionId} />
        </section>
      </Panel>
      {workspaceId === null ? null : (
        <OutputLane
          hostKey={hostKey}
          workspaceId={workspaceId}
          sessionId={sessionId}
          view={view}
          lane={lane}
          panel={panel}
        />
      )}
    </div>
  );
};

/** A session shared with you: the owner's Workspace is known only by its id in the session. */
const SharedColumns = ({ hostKey, sessionId }: SharedSessionRef) => {
  const workspaceId = useApp(
    (s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.workspaceId ?? null
  );

  return <SessionColumns hostKey={hostKey} workspaceId={workspaceId} sessionId={sessionId} />;
};

export const Columns = () => {
  const stage = stageOf(useSelection());
  const onboarding = useStage();

  return Stage.$match(stage, {
    Shared: (shared) => <SharedColumns hostKey={shared.hostKey} sessionId={shared.sessionId} />,
    // No Workspace here: the setup (onboarding O2), also while a new session waits for "home".
    Setup: ({ hostKey }) => (
      <Pane>{onboarding === "waiting" ? <WaitingStage /> : <HostStage hostKey={hostKey} />}</Pane>
    ),
    NewSession: ({ hostKey, workspaceId }) => (
      <NewSessionPane hostKey={hostKey} workspaceId={workspaceId} />
    ),
    NewSchedule: ({ hostKey, workspaceId }) => (
      <NewSchedulePane hostKey={hostKey} workspaceId={workspaceId} />
    ),
    NoSession: ({ hostKey, workspaceId }) => (
      <WorkspacePane hostKey={hostKey} workspaceId={workspaceId}>
        <slots.NoSession hostKey={hostKey} workspaceId={workspaceId} />
      </WorkspacePane>
    ),
    Session: ({ hostKey, workspaceId, sessionId }) => (
      <SessionColumns hostKey={hostKey} workspaceId={workspaceId} sessionId={sessionId} />
    ),
    // The body renders those itself (app/Shell.tsx); the session pane never mounts under them.
    Settings: () => null,
    Review: () => null,
    View: () => null,
  });
};

interface PaneAt {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
}

const NewSessionPane = ({ hostKey, workspaceId }: PaneAt) => {
  const { selectSession, closeNewSession } = useShellActions();

  return (
    <WorkspacePane hostKey={hostKey} workspaceId={workspaceId}>
      <slots.NewSession
        hostKey={hostKey}
        workspaceId={workspaceId}
        onStarted={(id: SessionId) => selectSession({ hostKey, sessionId: id })}
        onCancel={closeNewSession}
      />
    </WorkspacePane>
  );
};

const NewSchedulePane = ({ hostKey, workspaceId }: PaneAt) => {
  const { closeNewSession } = useShellActions();

  return (
    <WorkspacePane hostKey={hostKey} workspaceId={workspaceId}>
      {/* Schedules are Desktop App only (ENG-1705); a stale route says so. */}
      {hasClientCapability("localHostRpcs") ? (
        <slots.NewSchedule hostKey={hostKey} workspaceId={workspaceId} onCancel={closeNewSession} />
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center">
          <InDesktopApp surface="Schedules" />
        </div>
      )}
    </WorkspacePane>
  );
};
