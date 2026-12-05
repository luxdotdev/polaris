/**
 * Whether the thread shows Watch Turns in full: the user turned Developer Mode on (ADR 0124).
 * Asked once per connection; the phone never sets it (ENG-709).
 */
import { DEVELOPER_MODE_CAPABILITY } from "@polaris/protocol";
import { useEffect, useState } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useLiveHost } from "../runtime/hosts.tsx";

export const useUnfoldWatch = (connection: HostConnection | null): boolean => {
  const live = useLiveHost(connection);
  const [answer, setAnswer] = useState<{ readonly epoch: number; readonly stored: boolean }>();
  const asks = live !== null && live.capabilities.includes(DEVELOPER_MODE_CAPABILITY);
  const epoch = live?.epoch ?? null;

  useEffect(() => {
    if (connection === null || !asks || epoch === null) return;
    let current = true;

    void connection
      .run((client) => client["developerMode.get"]({}))
      .then(({ stored }) => {
        if (current) setAnswer({ epoch, stored });
      })
      .catch(() => undefined);

    return () => {
      current = false;
    };
  }, [connection, asks, epoch]);

  // An answer from an earlier connection no longer counts.
  return asks && answer?.epoch === epoch && answer.stored;
};
