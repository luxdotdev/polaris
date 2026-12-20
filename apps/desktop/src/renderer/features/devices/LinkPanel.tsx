/**
 * "Link a device" (Paper D1, D1b; SR-08): a one-time link as a QR code and "Copy link", in
 * a well of Linked devices, waiting for the phone until it links or expires. Never logged.
 */
import { SettingsButton, SettingsWell } from "@polaris/ui";
import { Match } from "effect";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import type { LinkOfferView } from "../../../shared/linkedDevicesContract.ts";
import { useNow } from "../../shell/useNow.ts";
import { polaris } from "../bridge.ts";
import { QrCode } from "../extensions/ui/QrCode.tsx";
import { createLink, type LinkPanelState, type OpenLink } from "./link.ts";
import { names, timeLeft } from "./model.ts";

export type { LinkPanelState } from "./link.ts";

/** Copies through the main process, which clears the clipboard after a minute. */
const CopyLink = ({ link }: { readonly link: string }) => {
  const [copied, setCopied] = useState(false);

  return (
    <SettingsButton
      onClick={() =>
        void polaris()
          .request("clipboard.writeSecret", { text: link })
          .then((result) => setCopied(result.ok))
      }
    >
      {copied ? "Copied" : "Copy link"}
    </SettingsButton>
  );
};

const Waiting = ({
  offer,
  labelOf,
  onCancel,
}: {
  readonly offer: LinkOfferView;
  readonly labelOf: (key: string) => string;
  readonly onCancel: () => void;
}) => {
  const now = useNow(1000);
  const reach = names([offer.hostKey, ...offer.shareTo].map(labelOf));

  return (
    <SettingsWell rows={false} className="p-panel flex-row gap-5" data-testid="link-panel">
      <QrCode
        text={offer.linkString}
        size={172}
        label="Link QR code"
        fallback="Copy the link instead."
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-body text-text-default font-medium">
            Scan with Polaris on your phone
          </h3>
          <p className="text-body text-text-subtle">
            It links once and reaches {reach} through the Polaris Relay. The code works once, for 5
            minutes.
          </p>
        </div>
        <div className="border-hairline bg-surface-sunken flex h-8 items-center gap-2 rounded-[6px] border pr-1 pl-2.5">
          <span className="text-caption text-text-default min-w-0 flex-1 truncate font-mono">
            polaris-link:v2:•••
          </span>
          <CopyLink link={offer.linkString} />
        </div>
        <p className="text-caption text-text-subtle">
          No camera? Paste the link into the phone instead. Polaris clears it from the clipboard
          after a minute.
        </p>
        <span className="flex-1" />
        <div className="flex items-center gap-3">
          <span className="text-caption text-text-subtle flex-1">
            Waiting for your phone · {timeLeft(offer.expiresAt, now)}
          </span>
          <SettingsButton variant="ghost" onClick={onCancel}>
            Cancel
          </SettingsButton>
        </div>
      </div>
    </SettingsWell>
  );
};

/**
 * The link's panel for this page: a link still open when the page goes is cancelled (V-339).
 * `onLinked` is taken once: pass a stable callback (the page's reload).
 */
export const useLink = (onLinked: () => void) => {
  const [link] = useState(() =>
    createLink({
      startLink: () => polaris().request("devices.startLink", {}),
      finishLink: (offer) =>
        polaris().request("devices.finishLink", {
          hostKey: offer.hostKey,
          linkId: offer.linkId,
          shareTo: offer.shareTo,
        }),
      cancelLink: ({ hostKey, linkId }) =>
        polaris().request("devices.cancelLink", { hostKey, linkId }),
      linked: onLinked,
    })
  );

  useEffect(() => () => link.send({ type: "leave" }), [link]);

  const state = useSyncExternalStore(link.subscribe, link.get);

  return {
    panel: state.panel,
    start: () => link.send({ type: "start" }),
    close: () => link.send({ type: "cancel" }),
    retry: () => link.send({ type: "retry" }),
    dismiss: () => link.send({ type: "dismiss", now: Date.now() }),
  };
};

/** A cancel the Host hasn't confirmed: the link still works until it expires, so Retry stays. */
const CancelFailed = ({
  link,
  message,
  labelOf,
  onRetry,
  onDismiss,
}: {
  readonly link: OpenLink;
  readonly message: string;
  readonly labelOf: (key: string) => string;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}) => {
  const now = useNow(1000);
  const expired = Date.parse(link.expiresAt) <= now;

  return (
    <SettingsWell rows={false} className="px-panel flex items-center justify-between gap-3 py-3">
      <p className="text-caption text-text-subtle" role="status">
        {expired
          ? "The link expired before it could be cancelled."
          : `Couldn't cancel the link on ${labelOf(link.hostKey)}: ${message}. It still works · ${timeLeft(link.expiresAt, now)}. Polaris keeps trying.`}
      </p>
      {expired ? (
        <SettingsButton variant="ghost" onClick={onDismiss}>
          Close
        </SettingsButton>
      ) : (
        <SettingsButton variant="ghost" onClick={onRetry}>
          Retry
        </SettingsButton>
      )}
    </SettingsWell>
  );
};

const Line = ({ text, action }: { readonly text: string; readonly action?: ReactNode }) => (
  <SettingsWell rows={false} className="px-panel flex items-center justify-between gap-3 py-3">
    <p className="text-caption text-text-subtle" role="status">
      {text}
    </p>
    {action}
  </SettingsWell>
);

/** The link's well while it opens, waits, or after it ended; nothing while closed. */
export const LinkPanel = ({
  panel,
  labelOf,
  onCancel,
  onRetry,
  onDismiss,
}: {
  readonly panel: LinkPanelState;
  readonly labelOf: (key: string) => string;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}) =>
  Match.value(panel).pipe(
    Match.discriminatorsExhaustive("kind")({
      closed: () => null,
      starting: () => (
        <Line
          text="Opening a link…"
          action={
            <SettingsButton variant="ghost" onClick={onCancel}>
              Cancel
            </SettingsButton>
          }
        />
      ),
      waiting: ({ offer }) => <Waiting offer={offer} labelOf={labelOf} onCancel={onCancel} />,
      cancelling: () => <Line text="Cancelling the link…" />,
      cancelFailed: ({ link, message }) => (
        <CancelFailed
          link={link}
          message={message}
          labelOf={labelOf}
          onRetry={onRetry}
          onDismiss={onDismiss}
        />
      ),
      ended: ({ line }) => (
        <Line
          text={line}
          action={
            <SettingsButton variant="ghost" onClick={onDismiss}>
              Close
            </SettingsButton>
          }
        />
      ),
    })
  );
