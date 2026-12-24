/**
 * Settings → Devices and the Polaris Relay route (ENG-461). Linking runs here so the
 * link string only crosses IPC once, to the QR code; nothing here logs it.
 */
import type { LiveSession } from "@polaris/client";
import { Clock, Effect, Option, SubscriptionRef } from "effect";
import type { RequestInput } from "../../shared/contract.ts";
import type { IpcError } from "../../shared/api.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import { linkEnvelope, reachable, type RelayHost } from "../linkedDevices/envelope.ts";

const sessionOf = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(Effect.flatMap((c) => c.session));

const onHost = <A, E extends { readonly _tag: string; readonly message: string }>(
  hostKey: string,
  call: (session: LiveSession) => Effect.Effect<A, E>
) => sessionOf(hostKey).pipe(Effect.flatMap(call), Effect.mapError(toIpcError));

const noRelay: IpcError = {
  code: "NoRelayHost",
  message: "Turn on the Polaris Relay for a host to link a device.",
};

/** Every connected Host with Linked Devices, in the Host list's order, with its route. */
const relayHosts = Effect.gen(function* () {
  const dir = yield* HostDirectory;
  const views = yield* SubscriptionRef.get(dir.views);

  const hosts = yield* Effect.forEach(views, (view) =>
    sessionOf(view.key).pipe(
      Effect.flatMap((session) =>
        session.capabilities.includes("linked-devices")
          ? Effect.map(session.client["relayRoute.status"](), (route) =>
              Option.some({
                host: { key: view.key, label: view.label, hostId: session.host.hostId, route },
                session,
              })
            )
          : Effect.succeedNone
      ),
      Effect.orElseSucceed(() => Option.none<{ host: RelayHost; session: LiveSession }>())
    )
  );

  return hosts.flatMap(Option.toArray);
});

/** A link's life on its Host when this app didn't see it open: the Daemon's five minutes. */
const LINK_TTL_MS = 5 * 60_000;

const linkKey = (hostKey: string, linkId: string) => `${hostKey}\u0000${linkId}`;

const startLink = (
  opened: (
    hostKey: string,
    linkId: string,
    expiresAt: string
  ) => Effect.Effect<void, never, HostDirectory>
) =>
  Effect.gen(function* () {
    const hosts = yield* relayHosts;
    const through = hosts.find((h) => reachable(h.host) && h.host.route.connected);

    if (through === undefined) return yield* Effect.fail(noRelay);

    const offer = yield* through.session.client["devices.link"]().pipe(Effect.mapError(toIpcError));

    yield* opened(through.host.key, offer.linkId, offer.expiresAt);
    const all = hosts.map((h) => h.host);

    const linkString = yield* Option.match(linkEnvelope(offer.linkString, through.host, all), {
      onNone: () =>
        Effect.fail<IpcError>({ code: "InvalidLink", message: "The host's link was not a link." }),
      onSome: Effect.succeed,
    });

    return {
      hostKey: through.host.key,
      linkId: offer.linkId,
      linkString,
      expiresAt: offer.expiresAt,
      shareTo: all.filter((h) => h.key !== through.host.key && reachable(h)).map((h) => h.key),
    };
  });

/** Waits for the link, then shares its device, unless the user cancelled the link first (V-350). */
const finishLink = (
  { hostKey, linkId, shareTo }: RequestInput<"devices.finishLink">,
  cancelled: (hostKey: string, linkId: string) => boolean
) =>
  Effect.gen(function* () {
    const device = yield* onHost(hostKey, (s) => s.client["devices.awaitLink"]({ linkId }));

    const shares = yield* Effect.forEach(
      cancelled(hostKey, linkId) ? [] : shareTo,
      (key) =>
        onHost(key, (s) =>
          s.client["devices.add"]({
            name: device.name,
            relayAddress: device.relayAddress,
            noiseKey: device.noiseKey,
          })
        ).pipe(
          Effect.as({ hostKey: key, ok: true }),
          Effect.orElseSucceed(() => ({ hostKey: key, ok: false }))
        ),
      { concurrency: "unbounded" }
    );

    return { device, shares };
  });

/**
 * Cancels a link on its Host. A refused cancel fails to the caller and keeps being retried here
 * until the Host takes it or the link expires, so a page that closes doesn't lose it (V-339).
 */
const linkCancels = (retryMs: number) => {
  // Each link this app opened that hasn't been seen to end: when it expires, in ms. No link string.
  const open = new Map<string, number>();
  const retrying = new Set<string>();
  // Each link a cancel was asked for, until it expires or its wait answers: its device isn't shared.
  const asked = new Map<string, number>();
  let pages = 0;

  const once = (hostKey: string, linkId: string) =>
    onHost(hostKey, (s) => s.client["devices.cancelLink"]({ linkId })).pipe(
      Effect.tap(() => Effect.sync(() => open.delete(linkKey(hostKey, linkId))))
    );

  const live = (key: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => (open.get(key) ?? 0) > now);

  const keepCancelling = (hostKey: string, linkId: string, key: string) =>
    Effect.gen(function* () {
      while (yield* live(key)) {
        yield* Effect.sleep(retryMs);

        if (!(yield* live(key))) break;
        yield* Effect.ignore(once(hostKey, linkId));
      }

      open.delete(key);
    }).pipe(Effect.ensuring(Effect.sync(() => retrying.delete(key))));

  const cancel = ({ hostKey, linkId }: RequestInput<"devices.cancelLink">) =>
    Effect.gen(function* () {
      const key = linkKey(hostKey, linkId);
      const until = open.get(key) ?? (yield* Clock.currentTimeMillis) + LINK_TTL_MS;

      open.set(key, until);
      asked.set(key, until);

      return yield* once(hostKey, linkId).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            if (retrying.has(key) || !(yield* live(key))) return;
            retrying.add(key);
            yield* Effect.forkDetach(keepCancelling(hostKey, linkId, key));
          })
        )
      );
    });

  const opened = (hostKey: string, linkId: string, expiresAt: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      for (const [key, until] of open) if (until <= now) open.delete(key);

      for (const [key, until] of asked) if (until <= now) asked.delete(key);
      open.set(linkKey(hostKey, linkId), Date.parse(expiresAt));
    });

  const linked = (hostKey: string, linkId: string) => {
    open.delete(linkKey(hostKey, linkId));
    asked.delete(linkKey(hostKey, linkId));
  };

  const cancelled = (hostKey: string, linkId: string) => asked.has(linkKey(hostKey, linkId));

  /** The page that showed the links is gone: each ends as if it had pressed Cancel. */
  const pageGone = Effect.suspend(() => {
    pages += 1;

    return Effect.forEach(
      [...open.keys()].filter((key) => !asked.has(key)),
      (key) => {
        const [hostKey = "", linkId = ""] = key.split("\u0000");

        return Effect.ignore(cancel({ hostKey, linkId }));
      },
      { concurrency: "unbounded", discard: true }
    );
  });

  /** `startLink`'s `opened` for the page asking now: a link that opens after it went is cancelled. */
  const openedFor = () => {
    const page = pages;

    return (hostKey: string, linkId: string, expiresAt: string) =>
      Effect.andThen(
        opened(hostKey, linkId, expiresAt),
        Effect.suspend(() =>
          page === pages ? Effect.void : Effect.ignore(cancel({ hostKey, linkId }))
        )
      );
  };

  return { cancel, openedFor, linked, cancelled, pageGone };
};

/** The window's `webContents`, as far as a page's life goes. */
interface Page {
  readonly once: (event: "destroyed", listener: () => void) => void;
  readonly on: (
    event: "did-start-navigation",
    listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void
  ) => void;
}

/** The handlers, with how often a refused link cancel is tried again. */
export const linkedDevicesWith = ({ cancelRetryMs }: { readonly cancelRetryMs: number }) => {
  const cancels = linkCancels(cancelRetryMs);

  const handlers = {
    "relayRoute.status": ({ hostKey }: RequestInput<"relayRoute.status">) =>
      onHost(hostKey, (s) => s.client["relayRoute.status"]()),
    "relayRoute.enable": ({ hostKey, url }: RequestInput<"relayRoute.enable">) =>
      onHost(hostKey, (s) => s.client["relayRoute.enable"]({ url })),
    "relayRoute.setUrl": ({ hostKey, url }: RequestInput<"relayRoute.setUrl">) =>
      onHost(hostKey, (s) => s.client["relayRoute.setUrl"]({ url })),
    "relayRoute.disable": ({ hostKey }: RequestInput<"relayRoute.disable">) =>
      onHost(hostKey, (s) => s.client["relayRoute.disable"]()),
    "devices.list": ({ hostKey }: RequestInput<"devices.list">) =>
      onHost(hostKey, (s) => s.client["devices.list"]()),
    "devices.startLink": () => Effect.suspend(() => startLink(cancels.openedFor())),
    "devices.finishLink": (input: RequestInput<"devices.finishLink">) =>
      finishLink(input, cancels.cancelled).pipe(
        Effect.tap(() => Effect.sync(() => cancels.linked(input.hostKey, input.linkId)))
      ),
    "devices.cancelLink": cancels.cancel,
    "devices.share": ({ hostKey, ...device }: RequestInput<"devices.share">) =>
      onHost(hostKey, (s) => s.client["devices.add"](device)),
    "devices.unlink": ({ hostKey, id }: RequestInput<"devices.unlink">) =>
      onHost(hostKey, (s) => s.client["devices.unlink"]({ id })),
  };

  /** Reloading or closing the window never unmounts the page, so its open links end here (ENG-1629). */
  const followPage = (
    page: Page,
    run: (effect: Effect.Effect<void, never, HostDirectory>) => void
  ) => {
    page.once("destroyed", () => run(cancels.pageGone));
    page.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) run(cancels.pageGone);
    });
  };

  return { handlers, followPage };
};

export const { handlers: linkedDevicesHandlers, followPage: endLinksWithPage } = linkedDevicesWith({
  cancelRetryMs: 3_000,
});
