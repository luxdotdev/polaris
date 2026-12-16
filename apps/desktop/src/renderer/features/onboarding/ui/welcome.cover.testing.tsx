/** The Welcome alone in a window, as the Shell shows it on first run (ENG-1553). */
import "../../../styles.css";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import type { PolarisApi } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { polaris, standInBridge } from "../../bridge.ts";
import { createOnboarding, OnboardingProvider } from "../index.ts";
import { Welcome } from "./Welcome.tsx";

document.documentElement.dataset["theme"] =
  new URLSearchParams(location.search).get("theme") ?? "dark";

standInBridge({
  request: () =>
    // SAFETY: every request is refused alike; the Welcome draws without any answer.
    Promise.resolve({ ok: false, error: { code: "Unsupported", message: "fixture" } } as never),
  subscribe: () => () => undefined,
  onAppEvent: () => () => undefined,
} satisfies PolarisApi);

const store = createStore<AppState>(() => initialState);

const connection: Connection = {
  store,
  openSession: () => () => undefined,
  setDensity: () => undefined,
  setAppearance: () => undefined,
};

createRoot(document.getElementById("root")!).render(
  <AppProvider
    value={{
      connection,
      navigation: createNavigation({ app: store, storage: null }),
      commands: createCommandRegistry({ platform: "mac" }),
    }}
  >
    <OnboardingProvider value={createOnboarding({ api: polaris(), store })}>
      <div className="h-screen">
        <Welcome />
      </div>
    </OnboardingProvider>
  </AppProvider>
);
