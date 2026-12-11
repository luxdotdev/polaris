/**
 * "Restart ‹service› with profiling" (DESIGN.md, Traces → Sidebar; Paper T2): restarts the open
 * (else newest) trace's root service with profiling on. The Daemon decides whether Polaris started
 * that process; its refusal shows here as it says it, never as success. It waits for Connected
 * and says what it stops (rule/remote-is-normal, rule/destructive-names-object).
 */
import { Predicate } from "effect";
import { useConnectionOf, useTrace, useTraces } from "../../data/hooks.tsx";
import { useProfilesApi } from "../../data/profiles.tsx";
import { useOpenTrace } from "../../model/openTrace.ts";
import type { RestartTarget } from "../../model/profile/restart.ts";
import { startRestart, useRestart } from "../../model/profile/restarts.ts";
import { selectProfile } from "../../model/profile/store.ts";
import type { TracesSessionKey } from "../../model/session.ts";
import { AttachButton } from "./AttachButton.tsx";
import { profileActionsViewOf, resetAttach, useAttach } from "./attach.ts";
import { type TargetRead, targetReadOf } from "./listView.ts";

const NEWEST = { limit: 1 } as const;

/** The open trace as the waterfall loaded it, else the newest one, read only for its processes. */
export const useTargetRead = (at: TracesSessionKey, traceId: string | null): TargetRead => {
  const open = useOpenTrace(at, traceId);
  const newest = useTraces(at, NEWEST);

  const newestId =
    open === null && newest.status === "ready" ? (newest.value.traces[0]?.id ?? null) : null;

  return targetReadOf(open, newest, useTrace(at, newestId));
};

export const RestartButton = ({
  at,
  target,
}: {
  readonly at: TracesSessionKey;
  readonly target: RestartTarget;
}) => {
  const api = useProfilesApi();
  const state = useRestart(at, target);
  const attach = useAttach(at, target);
  const { connected } = useConnectionOf(at.hostKey);

  const view = profileActionsViewOf({
    attach: attach?.value ?? "idle",
    restart: state.kind,
    connected,
    canAttach: api.attach !== undefined,
  });

  const restart = () => {
    if (view.restartDisabled) return;
    resetAttach(at, target);
    startRestart(
      at,
      target,
      () => api.restart(at, target.pid),
      (profile) => selectProfile(at, profile)
    );
  };

  return (
    <div className="flex flex-col gap-1">
      <AttachButton
        at={at}
        pid={target.pid}
        service={target.service}
        disabled={view.attachDisabled}
        showError={Predicate.isTagged(view.alert, "Attach")}
      />
      <button
        type="button"
        onClick={restart}
        disabled={view.restartDisabled}
        data-testid="profiles-restart"
        title={`Restart ${target.service} (pid ${target.pid}) with profiling`}
        className="border-text-strong/12 hover:bg-fill-hover focus-visible:ring-starlight flex h-[30px] w-full shrink-0 cursor-default items-center gap-1.5 rounded-full border px-2.5 outline-none focus-visible:ring-2 disabled:opacity-(--opacity-dimmed)"
      >
        <span className="bg-text-subtle size-1.5 shrink-0 rounded-full" aria-hidden />
        <span className="text-caption text-text-default min-w-0 truncate font-medium">
          {view.restartPending
            ? `Restarting ${target.service}…`
            : `Restart ${target.service} with profiling`}
        </span>
      </button>
      <p className="text-caption text-text-subtle px-2" data-testid="profiles-restart-consequence">
        {`Stops pid ${target.pid} and starts it again with profiling`}
      </p>
      {Predicate.isTagged(view.alert, "Restart") && state.kind === "refused" ? (
        <div
          className="flex flex-col gap-0.5 px-2 py-1"
          role="alert"
          data-testid="profiles-refused"
        >
          <p className="text-caption text-text-default">{state.error.message}</p>
          {state.error.fix === undefined ? null : (
            <p className="text-caption text-text-subtle">{state.error.fix}</p>
          )}
        </div>
      ) : null}
    </div>
  );
};
