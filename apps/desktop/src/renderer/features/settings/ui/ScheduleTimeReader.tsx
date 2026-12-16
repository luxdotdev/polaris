/**
 * Settings → Sessions' "Schedule times" card (ENG-1512, ADR 0145), beside Suggested replies: the
 * Harness and Model that read a Schedule's time from words. One choice for every host
 * (scheduleTimeReaderSync); automatic takes the same fallbacks as Suggested Replies.
 */
import { AUTO_SCHEDULE_TIME_READERS } from "@polaris/protocol";
import { SettingsCard, SettingsWell } from "@polaris/ui";
import type { RoleDefault } from "../../../../shared/contract.ts";
import { commitMessageModel } from "../../../../shared/sessionPrefs.ts";
import type { Choice } from "../model/reviewer.ts";
import { setSessionPrefs, useSettings } from "../store.ts";
import { ReviewerChoice, useModelName } from "./ReviewerChoice.tsx";
import { useModelHost } from "./ReviewerPage.tsx";

/** A new Harness starts on its automatic Model, or its commit-message one. */
export const timeReaderFor = (next: Choice, previous: RoleDefault | null): RoleDefault => {
  const auto = AUTO_SCHEDULE_TIME_READERS.find((f) => f.harness === next.harness);

  const model =
    next.harness === previous?.harness
      ? next.model
      : (auto?.model ?? commitMessageModel(next.harness));

  return {
    harness: next.harness,
    model,
    effort: auto !== undefined && auto.model === model ? auto.effort : null,
  };
};

/** What it costs, stated once: one small request when a time is typed, none when it fires. */
export const timeReaderCost = (model: string | null) =>
  `${
    model === null
      ? "Polaris reads typed times like “every sunday at noon” with one small request on the cheapest fast model that's ready."
      : `Polaris reads typed times like “every sunday at noon” with one small request on ${model}.`
  } Presets and saved schedules never ask a model.`;

export const ScheduleTimeReaderCard = () => {
  const reader = useSettings((s) => s.sessions.scheduleTimeReader);
  const modelHost = useModelHost();
  const host = reader === null ? null : modelHost(reader.harness);
  const modelName = useModelName(host, reader?.harness ?? "");
  const model = reader?.model == null ? null : modelName(reader.model);

  return (
    <SettingsCard
      title={
        <span className="flex items-baseline gap-2">
          Schedule times
          <span className="text-caption text-text-subtle font-normal">
            Read from your words on the New schedule page
          </span>
        </span>
      }
      status="Every host"
      data-testid="schedule-time-reader"
    >
      <SettingsWell>
        <p className="px-panel text-caption text-text-subtle py-[calc(var(--spacing-gap)+4px)]">
          {timeReaderCost(model)}
        </p>
        <div className="px-panel flex flex-wrap items-center gap-x-3 gap-y-2 py-[calc(var(--spacing-gap)+4px)]">
          <span className="text-body text-text-default flex-1 whitespace-nowrap">Read by</span>
          <div className="flex min-w-0 shrink items-center">
            <ReviewerChoice
              value={reader}
              allowAuto
              modelOnly
              modelHost={modelHost}
              onChange={(next) =>
                setSessionPrefs({
                  scheduleTimeReader: next === null ? null : timeReaderFor(next, reader),
                })
              }
            />
          </div>
        </div>
      </SettingsWell>
    </SettingsCard>
  );
};
