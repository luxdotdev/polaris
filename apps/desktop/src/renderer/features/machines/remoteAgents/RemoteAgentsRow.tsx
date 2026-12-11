/**
 * The host page's Remote agents route (ENG-1187, ADR 0124), beside the Polaris Relay and
 * Tailscale: the switch, the Grant and Permission Mode, what Polaris Cloud can read, and the
 * Remote Agents the host admitted, each revocable.
 */
import type { PermissionMode, RemoteAgentGrant } from "@polaris/protocol";
import {
  cn,
  SettingsButton,
  SettingsConfirmRow,
  SettingsRow,
  SettingsSelectRow,
  SettingsToggleRow,
  Switch,
} from "@polaris/ui";
import type { RemoteAgentsView, RemoteAgentView } from "../../../../shared/remoteAgentsContract.ts";
import { type Flow, FlowLine } from "../page/FlowLine.tsx";
import {
  agentCaption,
  disclosure,
  GRANT_CHOICES,
  MCP_URL,
  noteOf,
  PERMISSION_CAPTION,
  PERMISSION_CHOICES,
  permissionModeOf,
  type Phase,
  READ_HELD,
  revokeNote,
  stateLine,
  switchable,
  toggled,
} from "./model.ts";

export interface Choice {
  readonly grant: RemoteAgentGrant;
  readonly permissionMode: PermissionMode | null;
}

export interface RemoteAgentsRowProps {
  readonly phase: Phase;
  /** What the route holds while on; what turning it on will hold while off. */
  readonly choice: Choice;
  readonly busy: boolean;
  readonly now: number;
  readonly onSwitch: (on: boolean) => void;
  readonly onChoice: (choice: Choice) => void;
  readonly onSignIn: () => void;
  readonly onRevoke: (agentId: string) => void;
  /** Reads the route again after a failed read. */
  readonly onRetry: () => void;
}

const flowOf = (phase: Phase): Flow => {
  if (phase.kind === "turning-on") return "connecting";

  if (phase.kind !== "on") return "off";

  return phase.view.connected ? "live" : "connecting";
};

const CAPTION = "text-caption text-text-subtle break-words";

/** The card's label column: past the 120px flow line and its 10px gap, as Tailscale's notes. */
const LABEL_COLUMN = "pl-[130px]";

/** Rows in the label column, hairlines between them, controls in the switch's column. */
const LANE = "ml-[130px] mt-2.5 flex flex-col divide-y divide-hairline border-t border-hairline";

/** A kit row inside the lane: the lane already holds the card's padding. */
const IN_LANE = "px-0";

/** Choices can change whenever the host answers: off before turning on, on from the next request. */
const editable = (phase: Phase) =>
  phase.kind === "on" || phase.kind === "off" || phase.kind === "error";

const GrantRows = ({
  choice,
  disabled,
  onChoice,
}: {
  readonly choice: Choice;
  readonly disabled: boolean;
  readonly onChoice: (choice: Choice) => void;
}) => (
  <div
    className={LANE}
    role="group"
    aria-label="What remote agents may do"
    data-testid="remote-agents-grant"
  >
    <SettingsRow
      title={READ_HELD.title}
      caption={READ_HELD.caption}
      wrap
      className={IN_LANE}
      dimmed={disabled}
    />
    {GRANT_CHOICES.map(({ kind, title, caption }) => (
      <SettingsToggleRow
        key={kind}
        title={title}
        caption={caption}
        wrap
        className={IN_LANE}
        dimmed={disabled}
        disabled={disabled}
        checked={choice.grant.includes(kind)}
        onCheckedChange={(on) => onChoice({ ...choice, grant: toggled(choice.grant, kind, on) })}
      />
    ))}
    <SettingsSelectRow
      title="Permission mode"
      caption={PERMISSION_CAPTION}
      wrap
      className={IN_LANE}
      dimmed={disabled}
      disabled={disabled}
      value={choice.permissionMode ?? "default"}
      options={PERMISSION_CHOICES}
      onChange={(value) => onChoice({ ...choice, permissionMode: permissionModeOf(value) })}
    />
  </div>
);

const AgentRow = ({
  agent,
  view,
  now,
  onRevoke,
}: {
  readonly agent: RemoteAgentView;
  readonly view: RemoteAgentsView;
  readonly now: number;
  /** Null while the host is offline: the row is as last seen, with nothing to send. */
  readonly onRevoke: ((agentId: string) => void) | null;
}) => {
  const note = revokeNote(agent, view);
  const caption = agentCaption(agent, now);
  const id = agent.agentId;

  if (note !== null || id === null || onRevoke === null)
    return (
      <SettingsRow
        title={agent.name}
        caption={note === null ? caption : `${caption} · ${note}`}
        wrap
        className={IN_LANE}
      />
    );

  return (
    <SettingsConfirmRow
      title={agent.name}
      caption={caption}
      className={IN_LANE}
      action="Revoke"
      actionVariant="secondary"
      consequence={`${agent.name} can't renew its access. The access token it already holds keeps working until it expires. Its agent sessions keep running and stay yours.`}
      confirm={`Revoke ${agent.name}`}
      onConfirm={() => onRevoke(id)}
    />
  );
};

const Agents = ({
  view,
  now,
  onRevoke,
}: {
  readonly view: RemoteAgentsView;
  readonly now: number;
  readonly onRevoke: ((agentId: string) => void) | null;
}) => (
  <div
    className={LANE}
    role="group"
    aria-label="Remote agents on this host"
    data-testid="remote-agents-list"
  >
    {view.agents.length === 0 ? (
      <span className={cn(CAPTION, "py-[calc(var(--spacing-gap)+4px)]")}>
        No remote agents yet. Add <span className="text-code-inline font-mono">{MCP_URL}</span> to
        an agent, such as Claude, and sign in as {view.account?.login ?? "yourself"}.
      </span>
    ) : (
      view.agents.map((agent) => (
        <AgentRow key={agent.clientId} agent={agent} view={view} now={now} onRevoke={onRevoke} />
      ))
    )}
  </div>
);

/** Paper HS-D's row idiom: the flow line, "Remote agents" over its mono state, the switch. */
export const RemoteAgentsRow = ({
  phase,
  choice,
  busy,
  now,
  onSwitch,
  onChoice,
  onSignIn,
  onRevoke,
  onRetry,
}: RemoteAgentsRowProps) => {
  const line = stateLine(phase);
  const note = noteOf(phase);
  // Offline after being on, the agents stay as last seen, like the Grant.
  const was = phase.kind === "offline" && phase.was?.state === "on" ? phase.was : null;
  const view = phase.kind === "on" ? phase.view : was;
  const gateway = view?.gatewayLabel ?? "Polaris Cloud";

  const grant = phase.kind !== "checking" && phase.kind !== "failed";

  return (
    <div
      className={cn("flex flex-col px-4 pt-3.5", grant ? "pb-1" : "pb-3.5")}
      data-testid="remote-agents"
    >
      <div className="flex items-center gap-2.5">
        <FlowLine flow={flowOf(phase)} via="relay" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-body text-text-default">Remote agents</span>
          <span
            className="text-text-subtle truncate font-mono text-[10px] leading-[14px] uppercase"
            title={line}
          >
            {line}
          </span>
        </div>
        <Switch
          aria-label="Remote agents"
          checked={phase.kind === "on" || phase.kind === "turning-on"}
          disabled={!switchable(phase, busy)}
          onCheckedChange={onSwitch}
        />
      </div>
      <div className={cn("flex flex-col items-start gap-1.5 pt-1.5", LABEL_COLUMN)}>
        <span className={CAPTION} data-testid="remote-agents-disclosure">
          {disclosure(gateway)}
        </span>
        {note === null ? null : <span className={CAPTION}>{note}</span>}
        {phase.kind === "signed-out" && !phase.signingIn ? (
          <SettingsButton variant="ghost" className="h-6 px-2" onClick={onSignIn}>
            Sign in to Polaris Cloud
          </SettingsButton>
        ) : null}
        {phase.kind === "failed" ? (
          <SettingsButton variant="ghost" className="h-6 px-2" onClick={onRetry}>
            Retry
          </SettingsButton>
        ) : null}
      </div>
      {grant ? (
        <GrantRows choice={choice} disabled={busy || !editable(phase)} onChoice={onChoice} />
      ) : null}
      {view === null ? null : (
        <Agents view={view} now={now} onRevoke={phase.kind === "on" ? onRevoke : null} />
      )}
    </div>
  );
};
