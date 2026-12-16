/**
 * Mounts the Desktop App's renderer in a browser backed by a Relay `PolarisApi` bridge.
 * Exported so W2 (sign-in/BFF) and W3 (first run) can compose around the mounted shell.
 */
import { createRelayBridge, type WebRelayBridge } from "./bridge/index.ts";
import type { OpenApp } from "./ui/start.tsx";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import type { Appearance, PolarisApi } from "../../desktop/src/shared/api.ts";
import { App } from "../../desktop/src/renderer/app/App.tsx";
import { applyAppearance } from "../../desktop/src/renderer/appearance.ts";
import { arcadeCommands } from "../../desktop/src/renderer/features/arcade/index.ts";
import { polaris, standInBridge } from "../../desktop/src/renderer/features/bridge.ts";
import { installCrashReporting } from "../../desktop/src/renderer/features/crash/index.ts";
import { connectModelGate } from "../../desktop/src/renderer/features/harness/index.ts";
import { onNeedsYouEvent } from "../../desktop/src/renderer/features/needs-you/index.ts";
import { createOnboarding } from "../../desktop/src/renderer/features/onboarding/index.ts";
import { installPalette } from "../../desktop/src/renderer/features/palette/index.ts";
import { bannerEntry, recordBanner } from "../../desktop/src/renderer/features/session/index.ts";
import { send } from "../../desktop/src/renderer/features/session/dispatch.ts";
import {
  connectHostDeveloperModes,
  connectSettings,
  settingsCommands,
  settingsStore,
} from "../../desktop/src/renderer/features/settings/index.ts";
import {
  type ContributedCommand,
  createCommandRegistry,
} from "../../desktop/src/renderer/routes/commands.ts";
import { onDeepLinkEvent } from "../../desktop/src/renderer/routes/deepLink.ts";
import { createDocsLinkOpener } from "../../desktop/src/renderer/routes/docsLink.ts";
import {
  installKeyboard,
  installMouseButtons,
} from "../../desktop/src/renderer/routes/keyboard.ts";
import { createNavigation, type Navigation } from "../../desktop/src/renderer/routes/navigation.ts";
import { onOpenPullEvent, onOpenReviewEvent } from "../../desktop/src/renderer/routes/review.ts";
import { exposeSwitchTimes } from "../../desktop/src/renderer/routes/switchTimer.ts";
import { shellCommands, shellContext } from "../../desktop/src/renderer/shell/commands.ts";
import { workspaceCommands } from "../../desktop/src/renderer/shell/visibility.ts";
import { type Connection, connect } from "../../desktop/src/renderer/store/store.ts";

const safeStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export interface MountedWebApp {
  readonly connection: Connection;
  readonly navigation: Navigation;
  readonly unmount: () => void;
}

export const webCommands = (signOut: () => void): ReadonlyArray<ContributedCommand> => [
  {
    id: "web.signOut",
    title: "Sign out of the Web App",
    palette: { group: "app", keywords: ["logout", "account"] },
    handler: { run: signOut },
  },
];

export const mountWebApp = (
  rootElement: HTMLElement,
  bridge: PolarisApi,
  signOut: () => void
): MountedWebApp => {
  standInBridge(bridge);
  installCrashReporting();

  const api = polaris();
  const connection = connect(api);

  connectModelGate(connection.store);

  const storage = safeStorage();
  const onboarding = createOnboarding({ api, store: connection.store });

  const navigation = createNavigation({
    app: connection.store,
    storage,
    ensureWorkspace: onboarding.workspaceFor,
  });

  const linkMessage = (message: string) =>
    showToast({
      source: "starlight",
      icon: createElement(PixelFailedIcon, { size: 16 }),
      title: message,
    });

  const deepLinkActions = {
    ...navigation.actions,
    docsHost: () => navigation.store.getState().hostKey ?? navigation.current().hostKey,
    openDocs: createDocsLinkOpener(navigation, onboarding.ensureHomeWorkspace, linkMessage),
    message: linkMessage,
  };

  const commands = createCommandRegistry();

  commands.register(settingsCommands(navigation.actions));

  commands.register(
    shellCommands({
      connection,
      navigation,
      dark: () => {
        const { theme } = connection.store.getState();

        return theme === "system"
          ? matchMedia("(prefers-color-scheme: dark)").matches
          : theme === "dark";
      },
    })
  );

  commands.provide(shellContext({ connection, navigation }));
  commands.contribute(workspaceCommands({ app: connection.store.getState, navigation, send }));
  commands.contribute(arcadeCommands());
  commands.contribute(webCommands(signOut));
  installPalette({ commands, actions: navigation.actions, storage });

  const apply = (value: Appearance) => {
    applyAppearance(value);
    connection.setAppearance(value);
  };

  apply(settingsStore.getState().appearance);

  const unsubAppearance = settingsStore.subscribe((state, prev) => {
    if (state.appearance !== prev.appearance) apply(state.appearance);
  });

  const stopSettings = connectSettings(api);
  const stopDevModes = connectHostDeveloperModes(api);

  const stopEvents = api.onAppEvent((event) => {
    if (event.kind === "command") commands.run(event.id);
    else if (event.kind === "needs-you")
      onNeedsYouEvent(
        event,
        navigation.actions,
        (hostKey, sessionId) =>
          connection.store.getState().hostModels[hostKey]?.sessions.get(sessionId)?.pendingApprovals
      );
    else if (event.kind === "open-pull") onOpenPullEvent(event.pull, navigation.actions);
    else if (event.kind === "open-review") onOpenReviewEvent(event.target, navigation.actions);
    else if (event.kind === "deep-link")
      onDeepLinkEvent(event.link, connection.store, deepLinkActions);
    else if (event.kind === "agent-banner") recordBanner(bannerEntry(event));
  });

  const stopKeyboard = installKeyboard({ actions: navigation.actions, registry: commands });
  const stopMouse = installMouseButtons(commands);

  exposeSwitchTimes();

  const root = createRoot(rootElement);

  root.render(createElement(App, { value: { connection, navigation, commands }, onboarding }));

  return {
    connection,
    navigation,
    unmount: () => {
      root.unmount();
      stopKeyboard();
      stopMouse();
      stopEvents();
      stopDevModes();
      stopSettings();
      unsubAppearance();
      navigation.dispose();
      standInBridge(null);
    },
  };
};

export const openRelayApp: OpenApp = (element, session, signOut) => {
  const bridge: WebRelayBridge = createRelayBridge({
    credentials: session.credentials,
    hosts: session.hosts,
  });

  const app = mountWebApp(element, bridge, signOut);

  return {
    app,
    close: () => {
      app.unmount();
      void bridge.close();
    },
  };
};
