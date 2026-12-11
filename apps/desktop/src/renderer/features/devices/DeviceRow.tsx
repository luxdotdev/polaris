/** A Linked Device (Paper SR-08): when it was linked and last seen, Retry, and Unlink in place. */
import { SettingsButton, SettingsConfirmRow } from "@polaris/ui";
import { type DeviceSummary, deviceCaption } from "./model.ts";

/** `busy` is "Unlinking…" or "Sharing…" until the list it changed is back (04-2). */
export const DeviceRow = ({
  device,
  now,
  busy,
  onUnlink,
  onRetry,
}: {
  readonly device: DeviceSummary;
  readonly now: number;
  readonly busy: string | null;
  readonly onUnlink: () => void;
  readonly onRetry: () => void;
}) => (
  <div data-testid="device-row">
    <SettingsConfirmRow
      title={device.name}
      caption={deviceCaption(device, now)}
      action="Unlink"
      actionVariant="secondary"
      consequence="Unlinking cuts it off from every host now. To use it again, link it again."
      confirm={`Unlink ${device.name}`}
      onConfirm={onUnlink}
      {...(busy === null ? {} : { disabledReason: busy })}
    >
      {device.notShared.length > 0 ? (
        <SettingsButton variant="ghost" disabled={busy !== null} onClick={onRetry}>
          Retry
        </SettingsButton>
      ) : null}
    </SettingsConfirmRow>
  </div>
);
