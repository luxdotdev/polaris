/** Reads the empty states share. */
import type { HostView } from "../../../shared/api.ts";
import { useAvailability } from "../harness/index.ts";
import { readyCaptionOf } from "./model.ts";

/** "Claude Code 2.1.4 and Codex 0.52.0 are ready on Vega Studio", once the Host has answered. */
export const useReadyLine = (host: HostView) => {
  const { options, check } = useAvailability(host.key);

  return readyCaptionOf({
    check,
    connected: host.status.state === "connected",
    ready: options.filter((o) => o.status === "ready"),
    host: host.label,
  });
};
