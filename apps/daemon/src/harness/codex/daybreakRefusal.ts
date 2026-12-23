import { DAYBREAK_UNAVAILABLE_ON_MODEL, daybreakAccessOf, type Model } from "@polaris/protocol";
import { HarnessError } from "../HarnessDriver.ts";
import { accessDenied } from "../modelAccess.ts";

/** Check an existing Model listing without loading the Codex app-server client. */
export const daybreakRefusal = (models: ReadonlyArray<Model>, model: string | null) => {
  const row = models.find((m) => m.id === model);

  if (row?.daybreak === "available") return null;

  if (
    model !== null &&
    (row?.daybreak === "enrollmentRequired" ||
      (row?.daybreak == null && daybreakAccessOf(models) === "notGranted"))
  )
    return accessDenied("codex", model, "daybreak");

  return new HarnessError({ harness: "codex", message: DAYBREAK_UNAVAILABLE_ON_MODEL });
};
