/**
 * The Daemon card's Export diagnostics row (ENG-1133): one zip of the daemon's logs, this app's
 * crash log and recent turns, redacted on each machine, saved where the user picks.
 */
import { SettingsButton, SettingsRow } from "@polaris/ui";
import { useState } from "react";
import type { MachineView } from "../../../../shared/api.ts";
import { call } from "../hooks.tsx";

type Step =
  | { readonly step: "idle" }
  | { readonly step: "exporting" }
  | { readonly step: "saved"; readonly fileName: string };

const IDLE_CAPTION = "Daemon logs, the crash log and recent turns, with secrets removed";

/** Why it can't export now; null when it can. */
export const diagnosticsUnavailable = (machine: MachineView): string | null => {
  const status = machine.status;

  if (status === null || status.state !== "connected") return "Connect to this host to export";

  return status.capabilities.includes("host.diagnostics")
    ? null
    : "Update this host's daemon to export";
};

export const DiagnosticsRow = ({ machine }: { readonly machine: MachineView }) => {
  const [state, setState] = useState<Step>({ step: "idle" });
  const unavailable = diagnosticsUnavailable(machine);

  const run = async () => {
    setState({ step: "exporting" });
    const saved = await call("diagnostics.export", { hostKey: machine.key });
    setState(saved === null ? { step: "idle" } : { step: "saved", fileName: saved.fileName });
  };

  const caption =
    unavailable ?? (state.step === "saved" ? `Saved ${state.fileName}` : IDLE_CAPTION);

  return (
    <SettingsRow title="Export diagnostics" caption={caption} wrap>
      <SettingsButton
        variant="quiet"
        disabled={unavailable !== null || state.step === "exporting"}
        onClick={() => void run()}
      >
        {state.step === "exporting" ? "Exporting…" : "Export…"}
      </SettingsButton>
    </SettingsRow>
  );
};
