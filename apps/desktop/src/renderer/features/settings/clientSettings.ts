import { predictionStore } from "../editor/prediction/store.ts";
import { createElement } from "react";
/** Relay notices reuse the app's Polaris toast and its Undo action (DESIGN.md, Toasts). */
import { PixelCheckIcon, PixelFailedIcon, showToast } from "@polaris/ui";
import type { PolarisApi } from "../../../shared/api.ts";
import { Stage, type StageInput, stageOf } from "../../routes/stage.ts";

const changeMessage = (value: import("@polaris/protocol").ClientSettingChange["value"]) => {
  const text = JSON.stringify(value);

  return text.length <= 80
    ? `An agent changed this client setting to ${text}.`
    : "An agent changed this client setting.";
};

export const connectClientSettingNotices = (api: PolarisApi) =>
  api.onAppEvent((event) => {
    if (event.kind === "client-prediction")
      predictionStore.setState((state) => ({
        enabled: event.enabled,
        configured: event.configured,
        clientEndpoints: event.clientEndpoints,
        revision: state.revision + 1,
      }));

    if (event.kind === "prediction-settings")
      predictionStore.setState((state) => ({
        preferences: { ...state.preferences, [event.hostKey]: event.preferences },
        revision: state.revision + 1,
      }));

    if (event.kind !== "client-settings-changed") return;
    showToast({
      source: "starlight",
      icon: createElement(PixelCheckIcon, { size: 16 }),
      title: `Changed ${event.key}`,
      message: changeMessage(event.value),
      action: {
        label: "Undo",
        onAction: () => {
          void api.request("clientSettings.undo", { requestId: event.requestId }).then((result) => {
            if (!result.ok)
              showToast({
                source: "starlight",
                icon: createElement(PixelFailedIcon, { size: 16 }),
                title: "Couldn't undo the setting",
                message: result.error.message,
              });
          });
        },
      },
    });
  });

interface Navigation {
  /** The resolved selection: stable between changes (routes/navigation.ts). */
  readonly current: () => StageInput;
  readonly store: { readonly subscribe: (listener: () => void) => () => void };
}

/** Your own session on stage; a shared one, Settings or another view reports none. */
const ownSessionOnStage = (state: StageInput) => {
  const stage = stageOf(state);

  return Stage.$is("Session")(stage) ? stage.sessionId : null;
};

/**
 * Activity is sent on selection and window focus changes, with no polling. It reads the resolved
 * selection, so a session chosen before its Workspace arrives is reported once it does.
 */
export const reportClientSettingsActivity = (
  api: PolarisApi,
  navigation: Navigation,
  app: { readonly subscribe: (listener: () => void) => () => void }
) => {
  let reported: StageInput | null = null;

  const report = () => {
    const state = navigation.current();

    reported = state;
    void api.request("clientSettings.activity", {
      hostKey: state.hostKey,
      sessionId: ownSessionOnStage(state),
      active: document.hasFocus(),
    });
  };

  // The selection object changes only when it does, so the app's other updates send nothing.
  const changed = () => {
    if (navigation.current() !== reported) report();
  };

  let lastInput = 0;

  const interaction = () => {
    const now = performance.now();

    if (now - lastInput < 1000) return;
    lastInput = now;
    report();
  };

  report();
  const stopNav = navigation.store.subscribe(changed);
  const stopApp = app.subscribe(changed);
  window.addEventListener("pointerdown", interaction, true);
  window.addEventListener("keydown", interaction, true);
  window.addEventListener("focus", report);
  window.addEventListener("blur", report);

  return () => {
    stopNav();
    stopApp();
    window.removeEventListener("pointerdown", interaction, true);
    window.removeEventListener("keydown", interaction, true);
    window.removeEventListener("focus", report);
    window.removeEventListener("blur", report);
  };
};
