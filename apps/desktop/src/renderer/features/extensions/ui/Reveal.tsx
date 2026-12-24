/**
 * Right after pairing (Paper X2, X2b): the token, shown this once, as a QR
 * code and a pairing string to copy, and how it reaches the Host.
 */
import { decodePairingString } from "@polaris/protocol";
import {
  CopyButton,
  CopyProvider,
  type CopyWrite,
  SettingsButton,
  SettingsWell,
} from "@polaris/ui";
import { Option } from "effect";
import { sensitive } from "../../../../shared/inspectionView.ts";
import { polaris } from "../../bridge.ts";
import type { Paired } from "../useExtensions.ts";
import { QrCode } from "./QrCode.tsx";

/** "vega-studio.tail4e2a.ts.net" from the Remote Access URL; null when it is off. */
export const reachOf = (pairingString: string): string | null =>
  Option.match(decodePairingString(pairingString), {
    onNone: () => null,
    onSome: ({ url }) => (url === null ? null : (URL.parse(url)?.host ?? url)),
  });

/** The string holds the Pairing's token: main marks it secret and clears it after a minute. */
const writeSecret: CopyWrite = (text) =>
  polaris()
    .request("clipboard.writeSecret", { text })
    .then((result) => result.ok);

export const Reveal = ({
  paired,
  hostLabel,
  onDone,
}: {
  readonly paired: Paired;
  readonly hostLabel: string;
  readonly onDone: () => void;
}) => {
  const reach = reachOf(paired.pairingString);

  return (
    <SettingsWell rows={false} className="p-panel flex-row gap-5" data-testid="pairing-reveal">
      <div className="shrink-0" {...sensitive}>
        <QrCode text={paired.pairingString} size={172} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-body text-text-default font-medium">
            {paired.pairing.name} is paired with {hostLabel}
          </h3>
          <p className="text-body text-text-subtle">
            Scan the code with the extension, or paste the pairing string into it. This is the only
            time Polaris shows it.
          </p>
        </div>
        <div className="border-hairline bg-surface-sunken flex h-8 items-center gap-2 rounded-[6px] border pr-1 pl-2.5">
          <span
            className="text-caption text-text-default min-w-0 flex-1 truncate font-mono"
            data-testid="pairing-string"
            {...sensitive}
          >
            {paired.pairingString}
          </span>
          <CopyProvider write={writeSecret}>
            <CopyButton text={paired.pairingString} label="Copy" variant="button" buttonSize="xs" />
          </CopyProvider>
        </div>
        <p className="text-caption text-text-subtle">
          {reach === null
            ? `Remote access is off, so only extensions running on ${hostLabel} can connect.`
            : `Reaches ${hostLabel} at ${reach} through remote access`}
        </p>
        <span className="flex-1" />
        <div className="flex justify-end">
          <SettingsButton variant="primary" onClick={onDone}>
            Done
          </SettingsButton>
        </div>
      </div>
    </SettingsWell>
  );
};
