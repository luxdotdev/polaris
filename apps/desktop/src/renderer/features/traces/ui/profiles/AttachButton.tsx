import { Option } from "effect";
import { useProfilesApi } from "../../data/profiles.tsx";
import { restartOf } from "../../model/profile/restarts.ts";
import { selectProfile } from "../../model/profile/store.ts";
import type { TracesSessionKey } from "../../model/session.ts";
import { runAttach, useAttach } from "./attach.ts";

/** The user consents here; agent-initiated captures use a Pending Approval. */
export const AttachButton = ({
  at,
  pid,
  service,
  disabled = false,
  showError = true,
}: {
  readonly at: TracesSessionKey;
  readonly pid: number;
  readonly service: string;
  readonly disabled?: boolean;
  readonly showError?: boolean;
}) => {
  const api = useProfilesApi();
  const target = { pid, service };
  const snapshot = useAttach(at, target);

  if (!api.attach) return null;

  const pending = snapshot?.value === "pending";
  const error = snapshot === null ? null : Option.getOrNull(snapshot.context.error);

  const request = () => {
    if (disabled || pending || restartOf(at, target).kind === "pending") return;
    void runAttach(
      at,
      target,
      () => api.attach!(at, pid, 5),
      (profile) => selectProfile(at, profile)
    );
  };

  return (
    <div className="flex flex-col gap-1 px-2 py-1">
      <button
        type="button"
        disabled={disabled || pending}
        onClick={request}
        className="text-caption text-text-default focus-visible:ring-starlight rounded-card text-left outline-none focus-visible:ring-2 disabled:opacity-(--opacity-dimmed)"
      >
        {pending ? "Recording…" : `Profile ${service} for 5 s`}
      </button>
      <p className="text-caption text-text-subtle">
        Collects CPU samples for 5 seconds without restarting the process or opening a network port.
      </p>
      {showError && error !== null ? (
        <p role="alert" className="text-caption text-text-default">
          {`${error.message}${error.fix ? ` ${error.fix}` : ""}`}
        </p>
      ) : null}
    </div>
  );
};
