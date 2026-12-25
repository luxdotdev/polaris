import {
  type LinkedDevice,
  type LinkedDeviceId,
  type WebAppAccount,
  type WebAppAnnouncement,
  type WebAppBrowser,
  type WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import type { DeviceSession } from "../session.ts";
import type { WebAppStore } from "./store.ts";

export interface BrowserEvents {
  readonly serve: (session: DeviceSession, browser: LinkedDevice) => void;
  readonly changed: () => void;
  readonly peersChanged: () => void;
  readonly announce: (notices: ReadonlyArray<WebAppAnnouncement>) => void;
}

interface Open {
  readonly session: DeviceSession;
  readonly browser: LinkedDevice;
  expires: number;
  unlinking?: boolean;
}

/** One session per key. The connection's own LinkedDevice object, not just its id, authorizes a renewal. */
export class Browsers {
  private readonly sessions = new Map<LinkedDeviceId, Open>();
  private listed: ReadonlyArray<WebAppBrowser> = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly store: WebAppStore,
    private readonly events: BrowserEvents
  ) {}

  peers(): ReadonlyArray<RelayAddress> {
    // A concurrent feed must not withdraw the route for a self-unlink reply.
    const replying = [...this.sessions.values()].filter((open) => open.unlinking);

    const listed = this.listed
      .filter((browser) => !this.store.blocked(browser.noiseKey))
      .map((browser) => browser.relayAddress);

    return [...replying.map((open) => open.session.peer), ...listed];
  }

  feed(browsers: ReadonlyArray<WebAppBrowser>): void {
    this.listed = browsers;
    this.events.peersChanged();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.lapse();
  }

  /** Lists no browser and ends their sessions; idle expiry goes on. */
  lapse(): void {
    this.listed = [];

    for (const open of this.sessions.values()) open.session.end();
    this.sessions.clear();
  }

  ended(session: DeviceSession): void {
    for (const [id, open] of this.sessions) {
      if (open.session !== session) continue;
      this.sessions.delete(id);

      if (open.unlinking) this.events.peersChanged();
    }
  }

  unlink(id: LinkedDeviceId, self?: LinkedDevice): LinkedDevice | null {
    const open = this.sessions.get(id);

    if (self && (open?.browser !== self || open.unlinking)) return null;
    const browser = this.store.unlink(id, Date.now());

    if (browser !== null) {
      // The Wire closes this exact session after writing the self-unlink reply.
      if (self && open) open.unlinking = true;
      else {
        for (const current of this.sessions.values()) {
          if (current.browser.noiseKey === browser.noiseKey && !current.unlinking)
            current.session.end();
        }
      }

      this.schedule();
      this.changed(!self);
    }

    return browser;
  }

  private changed(updatePeers = true): void {
    this.events.changed();

    if (updatePeers) this.events.peersChanged();
  }

  /** Only the next idle expiry needs a timer; also check the clock synchronously on admission. */
  sweep(): void {
    this.expire(Date.now());
    this.schedule();
  }

  private expire(now: number): void {
    const expired = this.store.expire(now);

    for (const browser of expired) this.sessions.get(browser.id)?.session.end();

    if (expired.length > 0) this.changed();
  }

  private schedule(): void {
    clearTimeout(this.timer);

    const next = Math.min(
      ...this.store.active().map((browser) => Date.parse(browser.expiresAt ?? ""))
    );

    const expireBrowsers = () => this.sweep();

    if (Number.isFinite(next))
      this.timer = setTimeout(expireBrowsers, Math.max(0, next - Date.now()));
  }

  commit(account: WebAppAccount, claims: WebAppStatementClaims) {
    const now = Date.now();

    if (claims.exp * 1000 <= now) return null;
    this.expire(now);
    const result = this.store.admit(account, claims, now);

    if (result instanceof WebAppStatementRejected) return null;
    const { browser, notice } = result;

    if (notice !== null) this.events.announce([notice]);
    this.schedule();

    return (session: DeviceSession) => {
      this.sessions.get(browser.id)?.session.end();
      const expires = claims.exp * 1000;
      this.sessions.set(browser.id, { session, browser, expires });
      session.extendUntil(expires);
      this.events.serve(session, browser);
    };
  }

  renew(account: WebAppAccount, browser: LinkedDevice, claims: WebAppStatementClaims) {
    const open = this.sessions.get(browser.id);

    if (!open || open.browser !== browser || open.session.isClosed)
      return new WebAppStatementRejected({ reason: "unlinked" });
    const now = Date.now();
    const expires = claims.exp * 1000;

    if (open.expires <= now || expires <= open.expires)
      return new WebAppStatementRejected({ reason: "expired" });
    const result = this.store.admit(account, claims, now);

    if (result instanceof WebAppStatementRejected) return result;
    open.expires = expires;
    open.session.extendUntil(expires);
    this.events.changed();

    return { expiresAt: new Date(expires).toISOString() };
  }
}
