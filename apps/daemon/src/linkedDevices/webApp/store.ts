import type { Database } from "bun:sqlite";
import {
  LinkedDevice,
  LinkedDeviceId,
  WEB_APP_BROWSER_IDLE_EXPIRY_MS,
  WEB_APP_MAX_BROWSERS,
  WebAppAccount,
  WebAppAnnouncement,
  WebAppPasskey,
  type WebAppStatementClaims,
  WebAppStatementRejected,
} from "@polaris/protocol";
import { Schema, Struct } from "effect";

const Binding = Schema.Struct({ account: WebAppAccount, id: Schema.String.check(Schema.isUUID()) });

export type Binding = typeof Binding.Type;

const binding = Schema.decodeUnknownSync(Schema.fromJsonString(Binding));

const removal = Schema.decodeUnknownSync(
  Schema.Struct({
    prior: Schema.fromJsonString(Binding),
    hostId: Schema.NullOr(Schema.String),
  })
);

export type Removal = ReturnType<typeof removal>;

const passkeys = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(WebAppPasskey)));

const device = Schema.decodeUnknownSync(Schema.fromJsonString(LinkedDevice));

const announcement = Schema.decodeUnknownSync(Schema.fromJsonString(WebAppAnnouncement));

const row = Schema.decodeUnknownSync(Schema.Struct({ json: Schema.String }));

const iso = (now: number) => new Date(now).toISOString();

// Keep browser keys out of linked_devices: even an older Daemon must never accept one as a permanent link.
export const webAppStore = (db: Database) => {
  db.exec(`CREATE TABLE IF NOT EXISTS web_app_binding (id INTEGER PRIMARY KEY, json TEXT NOT NULL, passkeys TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS web_app_removals (id TEXT PRIMARY KEY, prior TEXT NOT NULL, hostId TEXT);
    CREATE TABLE IF NOT EXISTS web_app_devices (id TEXT PRIMARY KEY, noise TEXT NOT NULL, json TEXT NOT NULL, active INTEGER NOT NULL, blocked INTEGER NOT NULL, idle_cutoff INTEGER);
    CREATE INDEX IF NOT EXISTS web_app_keys ON web_app_devices(noise);
    CREATE TABLE IF NOT EXISTS web_app_announcements (id TEXT PRIMARY KEY, device TEXT, json TEXT NOT NULL)`);

  const current = () => {
    const result = db.query("SELECT json FROM web_app_binding WHERE id=1").get();

    return result === null ? null : binding(row(result).json);
  };

  const list = () =>
    db
      .query("SELECT json FROM web_app_devices ORDER BY rowid")
      .all()
      .map((r) => device(row(r).json));

  const active = () =>
    db
      .query("SELECT json FROM web_app_devices WHERE active=1")
      .all()
      .map((r) => device(row(r).json));

  const blocked = (noise: string) =>
    db.query("SELECT 1 FROM web_app_devices WHERE noise=? AND blocked=1 LIMIT 1").get(noise) !==
    null;

  const pending = () =>
    db
      .query("SELECT json FROM web_app_announcements ORDER BY rowid")
      .all()
      .map((r) => announcement(row(r).json));

  const acknowledge = (id: string) =>
    db.query("DELETE FROM web_app_announcements WHERE id=?").run(id).changes !== 0;

  const append = (notice: WebAppAnnouncement, id: string | null = null) => {
    db.query("INSERT INTO web_app_announcements VALUES (?,?,?)").run(
      notice.id,
      id,
      JSON.stringify(notice)
    );
  };

  const remove = (browser: LinkedDevice, now: number, reason: "idle" | "unlink" | "disable") => {
    const removed = new LinkedDevice(Struct.assign(browser, { unlinkedAt: iso(now) }));

    db.query(
      "UPDATE web_app_devices SET json=?, active=0, blocked=?, idle_cutoff=? WHERE id=?"
    ).run(
      JSON.stringify(removed),
      reason === "unlink" ? 1 : 0,
      reason === "idle" ? Date.parse(browser.expiresAt ?? "") : null,
      browser.id
    );
    db.query("DELETE FROM web_app_announcements WHERE device=?").run(browser.id);

    return removed;
  };

  const unlink = db.transaction((id: LinkedDeviceId, now: number) => {
    const result = db.query("SELECT json FROM web_app_devices WHERE id=?").get(id);

    if (result === null) return null;
    const browser = device(row(result).json);

    return browser.unlinkedAt === null ? remove(browser, now, "unlink") : browser;
  });

  const expire = db.transaction((now: number) =>
    active()
      .filter((d) => Date.parse(d.expiresAt ?? "") <= now)
      .map((d) => remove(d, now, "idle"))
  );

  const removals = () =>
    db
      .query("SELECT prior, hostId FROM web_app_removals")
      .all()
      .map((value) => removal(value));

  const unlisted = (id: string) => {
    db.query("UPDATE web_app_removals SET hostId=NULL WHERE id=?").run(id);
  };

  const forgotten = (id: string) => {
    db.query("DELETE FROM web_app_removals WHERE id=?").run(id);
  };

  const bind = db.transaction(
    (next: Binding | null, now: number, hostId: string): Removal | null => {
      const prior = current();

      const replace =
        next === null ||
        prior?.account.issuer !== next.account.issuer ||
        prior.account.personId !== next.account.personId;

      if (replace) {
        for (const browser of active())
          remove(browser, now, Date.parse(browser.expiresAt ?? "") <= now ? "idle" : "disable");
        db.exec("DELETE FROM web_app_binding; DELETE FROM web_app_announcements");
      }

      if (next !== null)
        db.query(`INSERT INTO web_app_binding VALUES(1,?, '[]')
      ON CONFLICT(id) DO UPDATE SET json=excluded.json`).run(JSON.stringify(next));

      if (!prior) return null;
      // A new capability for the same Account retires only the old secret, never its listing.
      const pending = { prior, hostId: replace ? hostId : null };
      db.query("INSERT INTO web_app_removals VALUES(?,?,?)").run(
        prior.id,
        JSON.stringify(prior),
        pending.hostId
      );

      return pending;
    }
  );

  const updatePasskeys = db.transaction(
    (account: WebAppAccount, next: ReadonlyArray<WebAppPasskey>, now: number) => {
      const before = passkeys(
        row(db.query("SELECT passkeys AS json FROM web_app_binding WHERE id=1").get()).json
      );

      const notices: WebAppAnnouncement[] = [];

      const fields = (passkey: WebAppPasskey) => ({
        account,
        at: iso(now),
        id: crypto.randomUUID(),
        passkey,
      });

      const ids = (keys: ReadonlyArray<WebAppPasskey>) => new Set(keys.map((key) => key.passkeyId));
      const prior = ids(before);
      const after = ids(next);

      for (const key of next)
        if (!prior.has(key.passkeyId))
          notices.push(WebAppAnnouncement.cases.PasskeyAdded.make(fields(key)));

      for (const key of before)
        if (!after.has(key.passkeyId))
          notices.push(WebAppAnnouncement.cases.PasskeyRemoved.make(fields(key)));

      for (const notice of notices) append(notice);
      db.query("UPDATE web_app_binding SET passkeys=? WHERE id=1").run(JSON.stringify(next));

      return notices;
    }
  );

  const admit = db.transaction(
    (account: WebAppAccount, claims: WebAppStatementClaims, now: number) => {
      const { noiseKey, relayAddress } = claims.cnf;
      const browsers = active();
      const prior = browsers.find((b) => b.noiseKey === noiseKey);

      if (blocked(noiseKey)) return new WebAppStatementRejected({ reason: "unlinked" });

      // An idle key may return only after a new passkey ceremony, even across a rebind.
      const stale = db
        .query("SELECT 1 FROM web_app_devices WHERE noise=? AND idle_cutoff >= ? LIMIT 1")
        .get(noiseKey, claims.auth_time * 1000);

      if (stale !== null) return new WebAppStatementRejected({ reason: "passkey-stale" });

      if (prior !== undefined && prior.relayAddress !== relayAddress)
        return new WebAppStatementRejected({ reason: "address" });

      if (prior === undefined && browsers.length >= WEB_APP_MAX_BROWSERS)
        return new WebAppStatementRejected({ reason: "browser-limit" });

      const browser = new LinkedDevice({
        id: prior?.id ?? LinkedDeviceId.make(`dev_${crypto.randomUUID()}`),
        name: claims.deviceName,
        kind: "web-app",
        noiseKey,
        relayAddress,
        createdAt: prior?.createdAt ?? iso(now),
        lastUsedAt: iso(now),
        expiresAt: iso(now + WEB_APP_BROWSER_IDLE_EXPIRY_MS),
        unlinkedAt: null,
      });

      db.query(`INSERT INTO web_app_devices VALUES(?,?,?,1,0,NULL)
      ON CONFLICT(id) DO UPDATE SET json=excluded.json`).run(
        browser.id,
        noiseKey,
        JSON.stringify(browser)
      );

      const notice =
        prior === undefined
          ? WebAppAnnouncement.cases.BrowserAdmitted.make({
              id: crypto.randomUUID(),
              account,
              device: browser,
              at: iso(now),
            })
          : null;

      if (notice !== null) append(notice, browser.id);

      return { browser, notice };
    }
  );

  return {
    current,
    bind,
    removals,
    unlisted,
    forgotten,
    list,
    active,
    blocked,
    unlink,
    expire,
    admit,
    pending,
    acknowledge,
    updatePasskeys,
  };
};

export type WebAppStore = ReturnType<typeof webAppStore>;
