import { Starter } from "@polaris/protocol";
/**
 * The conversation's header (Paper X-D): the session's Celestial, its title (click to rename),
 * and "Claude Code · Working · turn 24 · ⑂ main"; a menu for Fork, Open in terminal and
 * Archive. Context and the permission mode live in the composer's footer.
 */
import {
  cn,
  Button,
  ChevronDownIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  BranchIcon,
  Celestial,
  type Harness,
  harnessHue,
  harnessTextVar,
  Input,
  sessionCelestial,
} from "@polaris/ui";
import { Predicate } from "effect";
import { type ReactNode, useState } from "react";
import type { SessionData } from "../../../store/plain.ts";
import { sessionStateLabel, usageLimitLine } from "../../../shell/copy.ts";
import { keepTerminalFocus, OpenInTerminalItem } from "../../terminal/index.ts";
import { send } from "../dispatch.ts";
import { renameCommand } from "../model/intent.ts";
import { archiveSession, unarchiveSession } from "../archive.ts";
import { waitingOn, waitingPhrase } from "../model/background.ts";
import { BackgroundTasksHover } from "./background.tsx";
import { useLeadConstellation } from "../../constellation/hooks.ts";
import { hasClientCapability } from "../../bridge.ts";
import { HeaderShare, HeaderShareView, useHeaderShare } from "../../sharing/index.ts";

export interface SessionHeaderProps {
  readonly hostKey: string;
  readonly session: SessionData;
  readonly harness: Harness | null;
  readonly turnNumber: number | null;
  readonly canFork: boolean;
  readonly onFork: () => void;
  /** The branch or worktree the session runs on, in full. */
  readonly branch?: string | undefined;
}

export const startedBy = (starter: SessionData["starter"]) =>
  Starter.match(starter, {
    User: () => "Started by you",
    Cli: () => "Started by the CLI",
    AgentSession: (s) => `Started by session ${s.sessionId}`,
    Extension: (s) => `Started by extension ${s.pairingId}`,
    RemoteAgent: (s) => `Started by remote agent ${s.name} (${clientHost(s.clientId)})`,
    Schedule: () => "Started by a schedule",
  });

/** Where a Remote Agent's metadata lives: its name is self-asserted, this host is not. */
const clientHost = (clientId: string) => URL.parse(clientId)?.host ?? clientId;

/** "from Claude" in the state line, for a session a Remote Agent started; null otherwise. */
export const remoteStarterLabel = (starter: SessionData["starter"]): string | null =>
  Predicate.isTagged(starter, "RemoteAgent") ? `from ${starter.name}` : null;

/** "· main" after the state: it truncates down to 96px, then leaves the line whole, dot and all. */
const Detail = ({ children }: { readonly children: ReactNode }) => (
  <span className="flex max-w-max min-w-0 flex-[1_1_96px] items-center gap-1.5">
    <span className="text-body text-text-subtle shrink-0" aria-hidden="true">
      ·
    </span>
    {children}
  </span>
);

const RemoteStarter = ({ starter }: { readonly starter: SessionData["starter"] }) => {
  const label = remoteStarterLabel(starter);

  if (label === null) return null;

  return (
    <Detail>
      <span
        className="text-body text-text-subtle min-w-0 truncate"
        title={startedBy(starter)}
        data-testid="session-remote-starter"
      >
        {label}
      </span>
    </Detail>
  );
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const Title = ({
  hostKey,
  session,
  renamable,
}: {
  hostKey: string;
  session: SessionData;
  renamable: boolean;
}) => {
  const [editing, setEditing] = useState<string | null>(null);
  const title = session.title === "" ? "Untitled session" : session.title;

  const commit = () => {
    const command = editing === null ? null : renameCommand(session.id, editing);

    setEditing(null);

    if (command !== null && editing?.trim() !== session.title)
      void send(hostKey, command, "Couldn't rename");
  };

  if (editing !== null) {
    return (
      <Input
        autoFocus
        aria-label="Session title"
        value={editing}
        onChange={(event) => setEditing(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") setEditing(null);
        }}
        className="text-heading h-7"
      />
    );
  }

  return (
    <h1
      className="text-heading text-text-strong cursor-text truncate leading-[21px] tracking-[-0.01em]"
      title={renamable ? `${title}\nClick to rename` : title}
      data-testid="session-title"
      onClick={renamable ? () => setEditing(session.title) : undefined}
    >
      {title}
    </h1>
  );
};

const SessionMenu = ({
  hostKey,
  session,
  canFork,
  onFork,
}: Omit<SessionHeaderProps, "harness" | "turnNumber" | "branch">) => {
  const archived = session.state === "archived";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Session actions"
          data-testid="session-menu"
        >
          <ChevronDownIcon size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52" onCloseAutoFocus={keepTerminalFocus}>
        <DropdownMenuLabel
          className="text-caption text-text-subtle max-w-80 break-words whitespace-normal"
          aria-label="Session details"
        >
          {startedBy(session.starter)}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem needsInput disabled={!canFork} onSelect={onFork}>
          Fork…
        </DropdownMenuItem>
        <OpenInTerminalItem
          session={{
            hostKey,
            workspaceId: session.workspaceId,
            sessionId: session.id,
            state: session.state,
            title: session.title === "" ? session.harness : session.title,
          }}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid="archive-session"
          onSelect={() =>
            void (archived
              ? unarchiveSession(hostKey, session.id)
              : archiveSession(hostKey, session.id, session.title))
          }
        >
          {archived ? "Unarchive" : "Archive"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** "⑂ main": the branch in mono at full length; it truncates, then goes, when the panel is narrow. */
const Branch = ({ name }: { readonly name: string }) => (
  <span className="flex min-w-0 items-center gap-1" data-testid="session-branch" title={name}>
    <BranchIcon size={12} className="text-text-subtle shrink-0" />
    <span className="text-code-inline text-text-subtle min-w-0 truncate font-mono">{name}</span>
  </span>
);

export const SessionHeader = (props: SessionHeaderProps) => {
  const { hostKey, session, harness, turnNumber, branch } = props;
  const waiting = waitingOn(session);
  const lead = useLeadConstellation(hostKey, session.id) !== null;
  // Only on your own Host, once known: a Teammate's owner renames, forks and archives it.
  const share = useHeaderShare(hostKey, session.id);
  const owner = HeaderShareView.$is("Owner")(share);

  const state =
    waiting.length > 0
      ? waitingPhrase(waiting)
      : session.state === "limited"
        ? usageLimitLine(session.limitResetsAt)
        : capitalized(sessionStateLabel[session.state]);

  const turn = turnNumber === null || session.state === "limited" ? null : `· turn ${turnNumber}`;

  // Short of room the turn wraps out of the line first, whole; the state's own words stay.
  const stateLine = (
    <span
      className={cn(
        "text-body text-text-subtle tabular",
        waiting.length > 0 || session.state === "limited"
          ? "min-w-0 truncate"
          : "h-[1lh] min-w-min shrink-[9999] overflow-clip whitespace-normal"
      )}
      data-testid="session-state"
    >
      <span className="whitespace-nowrap">{state}</span>
      {turn === null ? null : (
        <>
          {" "}
          <span className="whitespace-nowrap">{turn}</span>
        </>
      )}
    </span>
  );

  return (
    <header className="gap-row-x pr-section flex shrink-0 items-center pt-3 pb-2 pl-5">
      <Celestial
        body={sessionCelestial(session.celestial, lead)}
        harness={session.harness}
        size={24}
        working={session.state === "working"}
        dormant={session.state === "dormant" || session.state === "archived"}
        data-testid="session-celestial"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <Title hostKey={hostKey} session={session} renamable={owner} />
        {/* One line tall: what doesn't fit wraps out of sight, so nothing runs under Share. */}
        <div
          className="text-body flex h-[1lh] min-w-0 flex-wrap content-start items-center gap-x-1.5 overflow-clip whitespace-nowrap"
          data-testid="session-line"
        >
          <span className="flex max-w-full min-w-0 items-center gap-1.5">
            {harness === null ? (
              <span className="text-body text-text-default min-w-0 truncate">
                {session.harness}
              </span>
            ) : (
              <span
                className="text-body min-w-0 truncate font-medium"
                style={{ color: harnessTextVar(harness) }}
              >
                {harnessHue(harness).name}
              </span>
            )}
            <span className="text-body text-text-subtle shrink-0" aria-hidden="true">
              ·
            </span>
            {waiting.length > 0 ? (
              <BackgroundTasksHover tasks={waiting}>{stateLine}</BackgroundTasksHover>
            ) : (
              stateLine
            )}
          </span>
          <RemoteStarter starter={session.starter} />
          {branch === undefined ? null : (
            <Detail>
              <Branch name={branch} />
            </Detail>
          )}
        </div>
      </div>
      {hasClientCapability("accounts") ? (
        <HeaderShare
          hostKey={hostKey}
          sessionId={session.id}
          workspaceId={session.workspaceId}
          title={session.title}
          view={share}
        />
      ) : null}
      {owner ? <SessionMenu {...props} /> : null}
    </header>
  );
};
