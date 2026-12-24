/**
 * Stop on a working Subagent (ENG-1142), where the Host and the session's Harness can stop one
 * while its Turn goes on. The Subagent tab says why not elsewhere; the transcript card stays quiet.
 */
import type { SessionId, SubagentId } from "@polaris/protocol";
import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@polaris/ui";
import { useApp } from "../../../shell/hooks.ts";
import { hostTextOf } from "../../../store/hostKinds.ts";
import { useHarnessModels } from "../../harness/index.ts";
import { mayDispatchKind } from "../deviceGrants.ts";
import { send, stopSubagent } from "../dispatch.ts";
import { hasCapability, useHost, useHostAway, useSession } from "../hooks.ts";
import { interruptTurn } from "../model/intent.ts";
import { harnessName } from "../model/polarisTools/words.ts";
import type { SessionTarget } from "./polarisTool/target.ts";
import { useSubagentGate } from "./subagentGate.ts";

/** Whether Stop works here; else why not, or null while the Harness's answer is pending. */
export type StopAbility =
  | { readonly can: true }
  | { readonly can: false; readonly reason: string | null };

export const useSubagentStop = ({ hostKey, sessionId }: SessionTarget): StopAbility => {
  const host = useHost(hostKey);
  const harness = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.harness);
  const hostCan = hasCapability(host, "session.stop-subagent");
  const allowed = mayDispatchKind("StopSubagent");

  const listing = useHarnessModels(
    hostKey,
    harness ?? "",
    harness !== undefined && hostCan && allowed
  );

  if (harness === undefined || !allowed) return { can: false, reason: null };

  if (!hostCan)
    return {
      can: false,
      reason: `Polaris on ${hostTextOf(hostKey)} is too old to stop one subagent.`,
    };

  if (listing.loading) return { can: false, reason: null };

  return listing.stopsSubagents === true
    ? { can: true }
    : { can: false, reason: `${harnessName(harness)} can't stop one subagent.` };
};

const BUTTON =
  "text-caption text-text-subtle hover:text-text-strong relative z-10 shrink-0 cursor-default rounded-full px-1.5 py-0.5";

/**
 * Stop for one working Subagent. `explain` shows it unavailable with the reason where it can't
 * (Output's Subagent tab); without it, nothing shows there (the transcript card).
 */
export const StopSubagent = ({
  target,
  subagentId,
  label,
  explain = false,
  className,
  session,
  stilled,
}: {
  readonly target: SessionTarget;
  readonly subagentId: SubagentId;
  /** Its agent type, for the accessible name. */
  readonly label: string;
  readonly explain?: boolean;
  readonly className?: string;
  /** A Polaris Subagent's own session: Stop interrupts its Turn there, on any Harness. */
  readonly session?: SessionId | null;
  /** Why what shows is stale, from Output's Subagent view (`subagentLive.ts`); null when current. */
  readonly stilled?: string | null;
}) => {
  const ability = useSubagentStop(target);
  const { away } = useHostAway(target.hostKey);
  const why = stilled === undefined ? away : stilled;

  // Its Host away: what shows is stale and no Stop can reach it, wherever it's drawn.
  if (why !== null) return <UnableStop label={label} reason={why} className={className} />;

  if (session !== undefined && session !== null)
    return (
      <PolarisStop hostKey={target.hostKey} session={session} label={label} className={className} />
    );

  if (ability.can)
    return (
      <button
        type="button"
        onClick={() => void stopSubagent(target.hostKey, target.sessionId, subagentId)}
        aria-label={`Stop ${label}`}
        data-testid="subagent-stop"
        className={cn(BUTTON, className)}
      >
        Stop
      </button>
    );

  if (!explain || ability.reason === null) return null;

  return <UnableStop label={label} reason={ability.reason} className={className} />;
};

/** A Polaris Subagent's Stop interrupts its own session's Turn, once its gate is open. */
const PolarisStop = ({
  hostKey,
  session,
  label,
  className,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  readonly label: string;
  readonly className?: string | undefined;
}) => {
  const gate = useSubagentGate(hostKey, session);
  const turnId = useSession(hostKey, session).turns.at(-1)?.turn.id ?? null;

  if (gate.reason !== null)
    return <UnableStop label={label} reason={gate.reason} className={className} />;

  return (
    <button
      type="button"
      onClick={() => {
        if (gate.still()) void send(hostKey, interruptTurn(session, turnId), "Couldn't stop");
      }}
      aria-label={`Stop ${label}`}
      data-testid="subagent-stop"
      className={cn(BUTTON, className)}
    >
      Stop
    </button>
  );
};

/** Stop shown unavailable, with why on hover and in its accessible name. */
const UnableStop = ({
  label,
  reason,
  className,
}: {
  readonly label: string;
  readonly reason: string;
  readonly className?: string | undefined;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      {/* aria-disabled, not disabled: it keeps focus and hover, so the reason shows. */}
      <button
        type="button"
        aria-disabled="true"
        aria-label={`Stop ${label}: ${reason}`}
        data-testid="subagent-stop-unable"
        className={cn(BUTTON, "text-text-faint hover:text-text-faint", className)}
      >
        Stop
      </button>
    </TooltipTrigger>
    <TooltipContent>{reason}</TooltipContent>
  </Tooltip>
);
