/**
 * The Web App without Desktop App only surfaces (`#desktop-only/states`, ENG-1705): the title bar,
 * a Desktop App only view, and Settings on a hidden section and on Views. Reaches no host.
 */
import { TooltipProvider } from "@polaris/ui";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { WEB_CLIENT_CAPABILITIES } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { TitleBar } from "../../../shell/TitleBar.tsx";
import { type AppState, initialState } from "../../../store/store.ts";
import { rawBridge, standInBridge } from "../../bridge.ts";
import { SettingsPage } from "../../settings/ui/SettingsPage.tsx";
import { InDesktopApp } from "../InDesktopApp.tsx";

const Frame = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <section className="flex flex-col gap-2" data-testid={`desktop-only-${label}`}>
    <h2 className="text-caption text-text-subtle">{label}</h2>
    <div className="border-hairline rounded-card bg-ground overflow-hidden border">{children}</div>
  </section>
);

export const mountDesktopOnlyPreview = (root: HTMLElement) => {
  const api = rawBridge();

  if (api !== null) standInBridge({ ...api, capabilities: WEB_CLIENT_CAPABILITIES });

  const store = createStore<AppState>(() => initialState);
  const navigation = createNavigation({ app: store, storage: null });

  const value = {
    connection: {
      store,
      openSession: () => () => undefined,
      setDensity: () => undefined,
      setAppearance: () => undefined,
    },
    navigation,
    commands: createCommandRegistry({ platform: "mac" }),
  };

  createRoot(root).render(
    <AppProvider value={value}>
      <TooltipProvider>
        <div className="bg-bg min-h-screen p-8" data-testid="desktop-only-preview">
          <div className="mx-auto flex w-[1180px] flex-col gap-6">
            <Frame label="title bar">
              <TitleBar />
            </Frame>
            <Frame label="view">
              <div className="grid h-[260px] place-items-center">
                <InDesktopApp surface="Data" />
              </div>
            </Frame>
            <Frame label="settings">
              <div className="flex h-[620px] flex-col">
                <SettingsPage route={{ section: "memory", adding: false }} />
              </div>
            </Frame>
            <Frame label="views">
              <div className="flex h-[720px] flex-col">
                <SettingsPage route={{ section: "views", adding: false }} />
              </div>
            </Frame>
          </div>
        </div>
      </TooltipProvider>
    </AppProvider>
  );

  return () => undefined;
};
