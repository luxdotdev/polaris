/** The colour pairs settings/telemetry draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../../theme/pairs.ts";

const LAST_REPORT_SHEET = "settings/telemetry/LastReportSheet.tsx";

const PRODUCT_TELEMETRY_SCREEN = "settings/telemetry/ProductTelemetryScreen.tsx";

const TELEMETRY_NOTICE = "settings/telemetry/TelemetryNotice.tsx";

export const SETTINGS_TELEMETRY_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(LAST_REPORT_SHEET, "text", "text", ["textDefault", "textSubtle"]),
  ...onAnySurface(PRODUCT_TELEMETRY_SCREEN, "text", "text", [
    "textSubtle",
    "textStrong",
    "textDefault",
  ]),
  ...onAnySurface(TELEMETRY_NOTICE, "text", "text", ["textStrong", "textSubtle"]),
];
