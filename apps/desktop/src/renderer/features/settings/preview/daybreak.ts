/**
 * The `daybreak-reviewer` and `daybreak-replies` scenes: Vega Studio saves a Daybreak pick and
 * attic-rpi's older Daemon can't (ADR 0147), so the page names what attic-rpi does instead.
 */
import { Match } from "effect";
import type { HostView, RequestOutput } from "../../../../shared/api.ts";
import { DEFAULT_SESSION_PREFS } from "../../../../shared/sessionPrefs.ts";
import { CODEX_MODELS, CODEX_READY, REVIEWER } from "../../schedule/preview/scene.tsx";
import { SOL, withDefault } from "../model/reviewer.ts";
import { settingsStore } from "../store.ts";

const OLDER = "attic";

export const isDaybreakScene = (scene: string) => scene.startsWith("daybreak-");

export const daybreakHosts = (base: HostView): ReadonlyArray<HostView> => [
  { ...base, label: "Vega Studio" },
  {
    ...base,
    key: OLDER,
    label: "attic-rpi",
    status: {
      ...base.status,
      capabilities: base.status.capabilities.filter((c) => c !== "session.daybreak-choices"),
    },
  },
];

const OLDER_REVIEWER: RequestOutput<"review.reviewerSettings"> = {
  settings: withDefault(REVIEWER.settings, SOL),
  resolved: { choice: SOL, source: "settings", note: null },
};

export const daybreakAnswer = (scene: string, method: string, hostKey: string | null) =>
  isDaybreakScene(scene)
    ? Match.value(method).pipe(
        Match.when("harness.availability", () => CODEX_READY),
        Match.when("harness.models", () => CODEX_MODELS),
        Match.when("review.reviewerSettings", () =>
          hostKey === OLDER ? OLDER_REVIEWER : REVIEWER
        ),
        Match.orElse(() => null)
      )
    : null;

export const seedDaybreakReplies = () =>
  settingsStore.setState({
    sessions: {
      ...DEFAULT_SESSION_PREFS,
      suggestedReplies: {
        enabled: true,
        fallback: { harness: "codex", model: "gpt-6-sol", effort: null, daybreak: true },
      },
    },
  });
