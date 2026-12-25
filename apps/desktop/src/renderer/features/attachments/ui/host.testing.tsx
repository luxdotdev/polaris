/** The app around an attachments test: one Host, "mac", whose Connection State the test changes. */
import type { ConnectionState } from "@polaris/protocol";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";

export const inHost = (children: ReactNode, state: ConnectionState = "connected") => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView("mac", state)] }));

  const value = {
    connection: {
      store,
      openSession: () => () => undefined,
      setDensity: () => undefined,
      setAppearance: () => undefined,
    },
    navigation: createNavigation({ app: store, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  return {
    tree: <AppProvider value={value}>{children}</AppProvider>,
    connect: (next: ConnectionState) => store.setState({ hosts: [hostView("mac", next)] }),
  };
};
