/** A Host's `harness.availability`, asked once per connection, as the Welcome's Harness check. */
import { askAnswer, askFor, askOf, askStart, isAsking } from "@polaris/view-state";
import { useEffect, useState } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import type { Availability } from "../model.ts";
import type { HarnessCheck } from "./found.ts";

interface Input {
  readonly hostKey: string;
  /** The connection's epoch: a failed or cut-off ask is asked again on the next one. */
  readonly epoch: number;
}

/** Another epoch of the same Host keeps its last answer on show. */
const sameSubject = (a: Input, b: Input) => a.hostKey === b.hostKey;

const OPTIONS = { sameSubject };

export const useHarnessCheck = (hostKey: string): HarnessCheck => {
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status);
  const listed = useApp((s) => s.hostsListed);
  const connected = host?.state === "connected";
  const canAsk = host?.capabilities.includes("harness.availability") ?? false;
  const epoch = host?.epoch ?? 0;
  const input: Input = { hostKey, epoch };
  const [state, setState] = useState(() => askStart<Input, Availability, string>(input));
  const current = askFor(state, input, OPTIONS);
  const asking = isAsking(current, input, OPTIONS);
  const { attempt } = current.ask;

  useEffect(() => {
    if (!connected || !canAsk || !asking) return undefined;
    const ask = { input: { hostKey, epoch }, attempt };
    let live = true;

    void polaris()
      .request("harness.availability", { hostKey, refresh: false })
      .then((result) => {
        if (!live) return;

        const outcome = result.ok
          ? { ok: true as const, value: result.value }
          : { ok: false as const, error: result.error.message };

        setState((s) => askAnswer(askFor(s, ask.input, OPTIONS), ask, outcome));
      });

    return () => {
      live = false;
    };
  }, [connected, canAsk, asking, attempt, hostKey, epoch]);

  if (listed && host === undefined) return "no-host";

  if (connected && !canAsk) return "unsupported";

  return askOf(state, input, host?.state, OPTIONS);
};
