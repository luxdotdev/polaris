/**
 * The Product telemetry notice (Paper T2/T2L; ADR 0142): a row above the composer, never a
 * dialog, so the composer and the Turn keep working. Shown until dismissed, turned off, or the
 * Settings page is opened; reports are held until then.
 */
import { SettingsButton } from "@polaris/ui";
import { useShellActions } from "../../../shell/hooks.ts";
import { saveProductTelemetry, useSettings } from "../store.ts";
import { noticeShown, releaseHold, turnOff } from "./model.ts";

/** Three rising bars: counts, not content. */
const BarsGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
    <path
      d="M2.5 12.5h11M4.5 12.5V9M8 12.5V5.5M11.5 12.5V7.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const now = () => new Date().toISOString();

export const TelemetryNotice = () => {
  const shown = useSettings((s) => s.version !== "" && noticeShown(s.productTelemetry));
  const { openSettings } = useShellActions();

  if (!shown) return null;

  return (
    <aside
      aria-label="Product telemetry"
      data-testid="telemetry-notice"
      className="bg-well flex flex-wrap items-center gap-x-3.5 gap-y-2 rounded-[12px] py-3 pr-3 pl-3.5 shadow-[inset_0_0_0_1px_var(--color-hairline)]"
    >
      <span className="bg-raised text-text-subtle flex size-7 shrink-0 items-center justify-center rounded-[8px]">
        <BarsGlyph />
      </span>
      <div className="flex min-w-[220px] flex-1 flex-col gap-0.5">
        <p className="text-label text-text-default">
          Help make Polaris better with anonymous usage metrics
        </p>
        <p className="text-caption text-text-subtle">
          Counts and timings each hour, never your code or prompts. Nothing is sent until you
          dismiss this.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <SettingsButton variant="ghost" onClick={() => openSettings("telemetry")}>
          What’s sent
        </SettingsButton>
        <SettingsButton
          variant="ghost"
          onClick={() => void saveProductTelemetry((s) => turnOff(s, now()))}
        >
          Turn off
        </SettingsButton>
        <SettingsButton onClick={() => void saveProductTelemetry((s) => releaseHold(s, now()))}>
          Dismiss
        </SettingsButton>
      </div>
    </aside>
  );
};
