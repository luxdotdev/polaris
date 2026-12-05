/**
 * The host page's Remote agents route (ENG-1187, ADR 0124), beside the Polaris Relay and
 * Tailscale: the switch, the Grant and Permission Mode, what Polaris Cloud can read, and the
 * Remote Agents the host admitted, each revocable.
 */
import type { PermissionMode, RemoteAgentGrant } from "@polaris/protocol";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsButton,
  SettingsConfirmRow,
  SettingsRow,
  Switch,
} from "@polaris/ui";
import type { RemoteAgentsView, RemoteAgentView } from "../../../../shared/remoteAgentsContract.ts";
import { type Flow, FlowLine } from "../page/FlowLine.tsx";
import {
  agentCaption,
  disclosure,
  GRANT_CHOICES,
  MCP_URL,
  NEVER_GRANTED,
  noteOf,
  PERMISSION_CHOICES,
  permissionModeOf,
  type Phase,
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
}

const flowOf = (phase: Phase): Flow => {
  if (phase.kind === "turning-on") return "connecting";

  if (phase.kind !== "on") return "off";

  return phase.view.connected ? "live" : "connecting";
};

const CAPTION = "text-caption text-text-subtle break-words";

/** Choices can change whenever the host answers: off before turning on, on from the next request. */
const editable = (phase: Phase) =>
  phase.kind === "on" || phase.kind === "off" || phase.kind === "error";

const GrantChoices = ({
  choice,
  disabled,
  onChoice,
}: {
  readonly choice: Choice;
  readonly disabled: boolean;
  readonly onChoice: (choice: Choice) => void;
}) => (
  <fieldset className="flex flex-col gap-1.5" data-testid="remote-agents-grant">
    <legend className="text-caption text-text-subtle mb-1">Remote agents may</legend>
    {GRANT_CHOICES.map(({ kind, label }) => (
      <label key={kind} className="text-body text-text-default flex items-center gap-2">
        <input
          type="checkbox"
          className="size-3.5 shrink-0 accent-current"
          checked={kind === "read" || choice.grant.includes(kind)}
          disabled={disabled || kind === "read"}
          onChange={(event) =>
            onChoice({ ...choice, grant: toggled(choice.grant, kind, event.currentTarget.checked) })
          }
        />
        {label}
      </label>
    ))}
    <span className={CAPTION}>{NEVER_GRANTED}</span>
    <Select
      value={choice.permissionMode ?? "default"}
      disabled={disabled}
      onValueChange={(value) => onChoice({ ...choice, permissionMode: permissionModeOf(value) })}
    >
      <SelectTrigger
        aria-label="Permission mode"
        className="px-row-x bg-surface-sunken mt-1 h-[calc(var(--spacing-tree-row)+2px)] w-fit gap-2"
      >
        <span className="text-caption text-text-subtle">Permission mode</span>
        <span className="text-body text-text-strong font-medium">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        {PERMISSION_CHOICES.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </fieldset>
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
  readonly onRevoke: (agentId: string) => void;
}) => {
  const note = revokeNote(agent, view);
  const caption = agentCaption(agent, now);
  const id = agent.agentId;

  if (note !== null || id === null)
    return (
      <SettingsRow title={agent.name} caption={note === null ? caption : `${caption} · ${note}`} />
    );

  return (
    <SettingsConfirmRow
      title={agent.name}
      caption={caption}
      action="Revoke"
      actionVariant="secondary"
      consequence={`${agent.name} is cut off on every host within 15 minutes. Its agent sessions keep running and stay yours.`}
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
  readonly onRevoke: (agentId: string) => void;
}) => {
  if (view.agents.length === 0)
    return (
      <span className={CAPTION}>
        No remote agents yet. Add <span className="text-code-inline font-mono">{MCP_URL}</span> to
        an agent, such as Claude, and sign in as {view.account?.login ?? "yourself"}.
      </span>
    );

  return (
    <div className="flex flex-col" data-testid="remote-agents-list">
      {view.agents.map((agent) => (
        <AgentRow key={agent.clientId} agent={agent} view={view} now={now} onRevoke={onRevoke} />
      ))}
    </div>
  );
};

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
}: RemoteAgentsRowProps) => {
  const line = stateLine(phase);
  const note = noteOf(phase);
  const view = phase.kind === "on" ? phase.view : null;
  const gateway = view?.gatewayLabel ?? "Polaris Cloud";

  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5" data-testid="remote-agents">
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
      <span className={CAPTION} data-testid="remote-agents-disclosure">
        {disclosure(gateway)}
      </span>
      {note === null ? null : <span className={CAPTION}>{note}</span>}
      {phase.kind === "signed-out" && !phase.signingIn ? (
        <SettingsButton variant="ghost" className="h-6 w-fit px-2" onClick={onSignIn}>
          Sign in to Polaris Cloud
        </SettingsButton>
      ) : null}
      {phase.kind === "checking" ? null : (
        <GrantChoices choice={choice} disabled={busy || !editable(phase)} onChoice={onChoice} />
      )}
      {view === null ? null : <Agents view={view} now={now} onRevoke={onRevoke} />}
    </div>
  );
};
