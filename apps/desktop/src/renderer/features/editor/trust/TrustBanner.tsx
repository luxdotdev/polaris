/**
 * The Trust banner (ENG-1130): the editor's strip while its Workspace is undecided and no card is
 * asking. Trust goes to the Daemon; Not now only hides it until the app restarts.
 */
import type * as P from "@polaris/protocol";
import { Button } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { LanguageApi } from "../../../../shared/api.ts";
import { hostInSentence } from "../../../shell/hostCopy.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { EditorStrip } from "../ui/Banner.tsx";
import { trustBannerText, trustFailure } from "./model.ts";
import { dismissTrustBanner, useTrustBanner } from "./store.ts";
import { loadWorkspaceTrust, setWorkspaceTrust } from "./workspace.ts";

type Phase =
  | { readonly kind: "asking" }
  | { readonly kind: "submitting" }
  | { readonly kind: "failed"; readonly error: P.LanguageError };

export interface TrustBannerProps {
  readonly hostKey: string;
  readonly workspaceId: string;
  /** Tests pass their own; the app uses the bridge's. */
  readonly api?: LanguageApi | undefined;
}

export const TrustBanner = ({ hostKey, workspaceId, api }: TrustBannerProps) => {
  const open = useTrustBanner(hostKey, workspaceId);
  const [phase, setPhase] = useState<Phase>({ kind: "asking" });
  const hostView = useApp((s) => s.hosts.find((h) => h.key === hostKey));
  const connected = hostView?.status.state === "connected";
  const host = hostInSentence(hostView);

  const workspace = useApp(
    (s) => s.hostModels[hostKey]?.workspaces.get(workspaceId)?.name ?? "this workspace"
  );

  useEffect(() => {
    const languages = api ?? polaris().languages;

    if (connected && languages !== undefined)
      void loadWorkspaceTrust(languages, hostKey, workspaceId);
  }, [api, connected, hostKey, workspaceId]);

  if (open === null) return null;
  const busy = phase.kind === "submitting";

  const trust = () => {
    const languages = api ?? polaris().languages;

    if (busy || languages === undefined) return;
    setPhase({ kind: "submitting" });
    void setWorkspaceTrust(languages, hostKey, open.trust, true).then((error) =>
      setPhase(error === null ? { kind: "asking" } : { kind: "failed", error })
    );
  };

  return (
    <EditorStrip
      role={phase.kind === "failed" ? "alert" : "status"}
      testId="trust-banner"
      kind={phase.kind}
      text={
        phase.kind === "failed" ? trustFailure(phase.error, host) : trustBannerText(workspace, host)
      }
    >
      <Button variant="ghost" disabled={busy} onClick={() => dismissTrustBanner(open.key)}>
        Not now
      </Button>
      <Button variant="secondary" aria-disabled={busy} onClick={trust}>
        {busy ? "Trusting…" : "Trust"}
      </Button>
    </EditorStrip>
  );
};
