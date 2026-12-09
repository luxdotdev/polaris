/**
 * Command Completion over one Terminal (ADR 0143): tells it its Host's capability and
 * folder, and renders its popup. Loaded lazily with the runtime.
 */
import type { RefObject } from "react";
import { useEffect } from "react";
import { useStore } from "zustand";
import { useApp } from "../../../shell/hooks.ts";
import { drawers } from "../store.ts";
import { CompletionPopup } from "./CompletionPopup.tsx";
import { COMPLETION_CAPABILITY, configureCompletion } from "./index.ts";

const openedIn = (terminalId: string) => {
  for (const drawer of Object.values(drawers.getState())) {
    const tab = drawer.tabs.find((t) => t.terminalId === terminalId);

    if (tab !== undefined) return tab.cwd;
  }

  return null;
};

export const CompletionLayer = ({
  hostKey,
  terminalId,
  surface,
}: {
  readonly hostKey: string;
  readonly terminalId: string;
  readonly surface: RefObject<HTMLDivElement | null>;
}) => {
  const canGenerate = useApp(
    (s) =>
      s.hosts.find((h) => h.key === hostKey)?.status.capabilities.includes(COMPLETION_CAPABILITY) ??
      false
  );

  const hostName = useApp(
    (s) => s.hosts.find((h) => h.key === hostKey)?.status.host?.hostname ?? null
  );

  const cwd = useStore(drawers, () => openedIn(terminalId));

  useEffect(() => {
    // Without a folder generators can't run; spec matches still show.
    configureCompletion(hostKey, terminalId, {
      canGenerate: canGenerate && cwd !== null,
      openedIn: cwd ?? "/",
      hostName,
    });
  }, [hostKey, terminalId, canGenerate, cwd, hostName]);

  return <CompletionPopup hostKey={hostKey} terminalId={terminalId} surface={surface} />;
};
