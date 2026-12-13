/** A Linked Device (Paper SR-08): when it was linked and last seen, Retry, and Unlink in place. */
import { SettingsButton, SettingsConfirmRow } from "@polaris/ui";
import {
  type DeviceSummary,
  deviceCaption,
  reachKey,
  type UnlinkReach,
  unlinkConsequence,
  unlinkHeld,
} from "./model.ts";

/**
 * `busy` is "Unlinking…" or "Sharing…" until the list it changed is back (04-2); Unlink also waits
 * while a connected Host is checking, and names each Host it can't reach (V-340). A change in who
 * it reaches closes an open confirmation, so it is only confirmed as it now reads.
 */
export const DeviceRow = ({
  device,
  now,
  busy,
  reach,
  onUnlink,
  onRetry,
}: {
  readonly device: DeviceSummary;
  readonly now: number;
  readonly busy: string | null;
  readonly reach: UnlinkReach;
  readonly onUnlink: () => void;
  readonly onRetry: () => void;
}) => {
  const held = busy ?? unlinkHeld(reach);

  return (
    <div data-testid="device-row">
      <SettingsConfirmRow
        key={reachKey(reach)}
        title={device.name}
        caption={deviceCaption(device, now)}
        action="Unlink"
        actionVariant="secondary"
        consequence={unlinkConsequence(reach)}
        confirm={`Unlink ${device.name}`}
        onConfirm={() => {
          if (unlinkHeld(reach) === null) onUnlink();
        }}
        {...(held === null ? {} : { disabledReason: held })}
      >
        {device.notShared.length > 0 ? (
          <SettingsButton variant="ghost" disabled={busy !== null} onClick={onRetry}>
            Retry
          </SettingsButton>
        ) : null}
      </SettingsConfirmRow>
    </div>
  );
};
