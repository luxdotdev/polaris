import type { HostId, WorkspaceId } from "@polaris/protocol";
import { SettingsButton, SettingsEmpty } from "@polaris/ui";
import type { ReactNode } from "react";
import { memoryFailure, type MemoryRead } from "./reads.ts";

export interface Target {
  readonly hostKey: string;
  readonly hostId: HostId;
  readonly epoch: number;
  readonly workspaceId: WorkspaceId | null;
}

export const ReadMessage = <A,>({
  reading,
  last,
  connected,
  loading,
  render,
  retry,
}: {
  readonly reading: MemoryRead<A>;
  readonly last: A | null;
  readonly connected: boolean;
  readonly loading: string;
  readonly render: (value: A) => ReactNode;
  readonly retry: () => void;
}) => {
  if (!connected)
    return last === null ? (
      <SettingsEmpty>Nothing loaded for this view.</SettingsEmpty>
    ) : (
      render(last)
    );

  if (!("ok" in reading))
    return (
      <SettingsEmpty>
        <span role="status">{loading}</span>
      </SettingsEmpty>
    );

  if (!reading.ok)
    return (
      <SettingsEmpty>
        <span role="alert">{memoryFailure(reading.error)}</span>{" "}
        <SettingsButton onClick={retry}>Retry</SettingsButton>
      </SettingsEmpty>
    );

  return render(reading.value);
};
