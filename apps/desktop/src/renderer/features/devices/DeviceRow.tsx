/**
 * A Linked Device (Paper SR-08; "Web App" D2): when it was linked and last seen, Retry, and Unlink
 * in place. A Web App browser says whom it signed in as, where, when it expires unused, and "New"
 * until a Client acknowledges its arrival.
 */
import {
  SettingsAskingRow,
  SettingsButton,
  SettingsConfirmRow,
  useSettingsConfirm,
} from "@polaris/ui";
import {
  type DeviceSummary,
  deviceCaption,
  keyLine,
  reachKey,
  shareConsequence,
  shareKey,
  type UnlinkReach,
  unlinkConsequence,
  unlinkHeld,
} from "./model.ts";
import { useEffect, useState } from "react";
import { createStatusReads } from "../settings/webAppAccess/status.ts";
import {
  browserCaption,
  browserKind,
  browserUnlinkConsequence,
  newBrowsersOf,
} from "./webApp/model.ts";
import { useWebAppHosts } from "./webApp/store.ts";

/** Keyed by the browser's links and connections. A new visit starts with no login. */
const BrowserTitle = ({ device }: { readonly device: DeviceSummary }) => {
  const [hosts] = useState(() => device.on.map((o) => o.hostKey));
  const [login, setLogin] = useState<string>();

  useEffect(() => {
    const visit = createStatusReads();

    for (const host of hosts) {
      visit.read(host, (result) => {
        if (result.ok && result.value?.state === "on") {
          const bound = result.value.account?.login;
          setLogin((current) => current ?? bound);
        }
      });
    }

    return visit.clear;
  }, [hosts]);

  return (
    <span>
      {device.name}
      <span className="text-text-subtle"> · {browserKind(login)}</span>
    </span>
  );
};

/** An app's name, marked when another key's device has it too: only the key tells them apart. */
const AppTitle = ({ device }: { readonly device: DeviceSummary }) => (
  <span>
    {device.name}
    {device.nameShared ? (
      <span className="text-text-subtle"> · same name as another device</span>
    ) : null}
  </span>
);

/** The words of a row: an app's as before, a browser's per D2. */
const useWords = (
  device: DeviceSummary,
  hostLabels: ReadonlyArray<string>,
  reach: UnlinkReach,
  now: number,
  refresh: string
) => {
  const webApp = useWebAppHosts();

  if (device.kind === "app")
    return {
      title: <AppTitle device={device} />,
      caption: deviceCaption(device, now),
      consequence: unlinkConsequence(reach),
      fresh: false,
    };

  return {
    title: (
      <BrowserTitle
        key={JSON.stringify([refresh, device.on.map((o) => [o.hostKey, o.id])])}
        device={device}
      />
    ),
    caption: browserCaption(device, hostLabels, now),
    consequence: browserUnlinkConsequence(reach),
    fresh: newBrowsersOf(webApp).some((b) => b.noiseKey === device.noiseKey),
  };
};

/**
 * `busy` is "Unlinking…" or "Sharing…" until the list it changed is back (04-2); Unlink also waits
 * while a connected Host is checking, and names each Host it can't reach (V-340). Retry asks too,
 * naming the Hosts that listed the device and those it would be added to (V-342), and shows the
 * device's key, which its name can't stand in for (V-534). A change in either closes an open
 * confirmation, so it is only confirmed as it now reads.
 */
export const DeviceRow = (props: DeviceRowProps) => (
  <div data-testid="device-row" data-kind={props.device.kind}>
    <DeviceRowBody key={`${reachKey(props.reach)}${shareKey(props.device)}`} {...props} />
  </div>
);

interface DeviceRowProps {
  readonly device: DeviceSummary;
  /** The labels of the Hosts it is linked on, in `device.on`'s order. */
  readonly hostLabels: ReadonlyArray<string>;
  readonly now: number;
  readonly busy: string | null;
  readonly reach: UnlinkReach;
  readonly onUnlink: () => void;
  readonly onRetry: () => void;
  /** Changes with its links and their Hosts' connections: the bound Account is read again. */
  readonly refresh?: string;
}

const DeviceRowBody = ({
  device,
  hostLabels,
  now,
  busy,
  reach,
  onUnlink,
  onRetry,
  refresh = "",
}: DeviceRowProps) => {
  const held = busy ?? unlinkHeld(reach);
  const words = useWords(device, hostLabels, reach, now, refresh);

  const {
    asking: askingToShare,
    trigger,
    cancel,
    ask,
    stop,
    confirm,
  } = useSettingsConfirm(busy !== null, onRetry);

  if (askingToShare)
    return (
      <SettingsAskingRow
        tone="plain"
        title={words.title}
        consequence={
          <>
            {shareConsequence(device, hostLabels)}
            <span className="text-text-subtle mt-0.5 block font-mono break-words select-text">
              {keyLine(device)}
            </span>
          </>
        }
        confirm={`Share ${device.name}`}
        cancelRef={cancel}
        onCancel={stop}
        onConfirm={confirm}
      />
    );

  return (
    <SettingsConfirmRow
      title={words.title}
      caption={words.caption}
      action="Unlink"
      actionVariant="secondary"
      consequence={words.consequence}
      confirm={`Unlink ${device.name}`}
      onConfirm={() => {
        if (unlinkHeld(reach) === null) onUnlink();
      }}
      {...(held === null ? {} : { disabledReason: held })}
    >
      {words.fresh ? (
        <span className="text-text-subtle font-mono text-[10px] uppercase" data-testid="device-new">
          New
        </span>
      ) : null}
      {device.notShared.length > 0 ? (
        <SettingsButton ref={trigger} variant="ghost" disabled={busy !== null} onClick={ask}>
          Retry
        </SettingsButton>
      ) : null}
    </SettingsConfirmRow>
  );
};
