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

const Binding = Schema.Struct({
  account: WebAppAccount,
  id: Schema.String.check(Schema.isUUID()),
  gone: Schema.optionalKey(Schema.Literal(true)),
});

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

const MAX_PENDING_ARRIVALS = 128;

const REMOVED_RETENTION_MS = 14 * 86_400_000;

const iso = (now: number) => new Date(now).toISOString();

// Keep browser keys out of linked_devices: even an older Daemon must never accept one as a permanent link.
export const webAppStore = (db: Database) => {
  db.exec(`CREATE TABLE IF NOT EXISTS web_app_binding (id INTEGER PRIMARY KEY, json TEXT NOT NULL, passkeys TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS web_app_removals (id TEXT PRIMARY KEY, prior TEXT NOT NULL, hostId TEXT);
    CREATE TABLE IF NOT EXISTS web_app_devices (id TEXT PRIMARY KEY, noise TEXT NOT NULL, json TEXT NOT NULL, active INTEGER NOT NULL, blocked INTEGER NOT NULL, idle_cutoff INTEGER);
    CREATE INDEX IF NOT EXISTS web_app_keys ON web_app_devices(noise);
    CREATE TABLE IF NOT EXISTS web_app_tombstones (noise TEXT PRIMARY KEY, blocked INTEGER NOT NULL, idle_cutoff INTEGER) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS web_app_arrival_pushes (issuer TEXT NOT NULL, person TEXT NOT NULL, sent INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS web_app_announcements (id TEXT PRIMARY KEY, device TEXT, json TEXT NOT NULL)`);

  // Migrate existing restrictions before any device history is pruned. A key can have several idle expiries.
  db.exec(`INSERT INTO web_app_tombstones
    SELECT noise, max(blocked), max(idle_cutoff) FROM web_app_devices
    WHERE blocked=1 OR idle_cutoff IS NOT NULL GROUP BY noise
    ON CONFLICT(noise) DO UPDATE SET blocked=max(blocked,excluded.blocked),
      idle_cutoff=nullif(max(coalesce(idle_cutoff,0),coalesce(excluded.idle_cutoff,0)),0)`);

  const prune = (now: number) => {
    db.query(`DELETE FROM web_app_devices WHERE active=0 AND (
      json_extract(json,'$.unlinkedAt') <= ? OR rowid IN (
        SELECT rowid FROM web_app_devices WHERE active=0
        ORDER BY json_extract(json,'$.unlinkedAt') DESC, rowid DESC LIMIT -1 OFFSET ?))`).run(
      iso(now - REMOVED_RETENTION_MS),
      WEB_APP_MAX_BROWSERS
    );
  };

  const allowArrivalPush = db.transaction((account: WebAppAccount, now: number) => {
    db.query("DELETE FROM web_app_arrival_pushes WHERE sent <= ?").run(now - 60_000);

    return (
      db
        .query(`INSERT INTO web_app_arrival_pushes SELECT ?,?,? WHERE
      (SELECT count(*) FROM web_app_arrival_pushes WHERE issuer=? AND person=?) < 3`)
        .run(account.issuer, account.personId, now, account.issuer, account.personId).changes === 1
    );
  });

  const current = () => {
    const result = db.query("SELECT json FROM web_app_binding WHERE id=1").get();

    return result === null ? null : binding(row(result).json);
  };

  const list = (now = Date.now()) => {
    prune(now);

    return db
      .query("SELECT json FROM web_app_devices ORDER BY rowid")
      .all()
      .map((r) => device(row(r).json));
  };

  const active = () =>
    db
      .query("SELECT json FROM web_app_devices WHERE active=1")
      .all()
      .map((r) => device(row(r).json));

  const blocked = (noise: string) =>
    db.query("SELECT 1 FROM web_app_tombstones WHERE noise=? AND blocked=1 LIMIT 1").get(noise) !==
    null;

  const pending = () =>
    db
      .query("SELECT json FROM web_app_announcements ORDER BY rowid")
      .all()
      .map((r) => announcement(row(r).json));

  // Fail closed instead of dropping an unacknowledged arrival or letting the stream grow without bound.
  const arrivalsFull = () =>
    db
      .query("SELECT 1 FROM web_app_announcements WHERE device IS NOT NULL LIMIT 1 OFFSET ?")
      .get(MAX_PENDING_ARRIVALS - 1) !== null;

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
    const removed =
      browser.unlinkedAt === null
        ? new LinkedDevice(Struct.assign(browser, { unlinkedAt: iso(now) }))
        : browser;

    db.query(
      "UPDATE web_app_devices SET json=?, active=0, blocked=?, idle_cutoff=? WHERE id=?"
    ).run(
      JSON.stringify(removed),
      reason === "unlink" ? 1 : 0,
      reason === "idle" ? Date.parse(browser.expiresAt ?? "") : null,
      browser.id
    );

    if (reason !== "disable")
      db.query(`INSERT INTO web_app_tombstones SELECT noise, blocked, idle_cutoff FROM web_app_devices WHERE id=?
        ON CONFLICT(noise) DO UPDATE SET blocked=excluded.blocked, idle_cutoff=excluded.idle_cutoff`).run(
        browser.id
      );
    prune(now);

    return removed;
  };

  const unlink = db.transaction((id: LinkedDeviceId, now: number) => {
    const result = db.query("SELECT json FROM web_app_devices WHERE id=?").get(id);

    if (result === null) return null;
    const browser = device(row(result).json);

    if (browser.unlinkedAt === null) return remove(browser, now, "unlink");

    // An old device id still revokes the key, including any newer admission under another id.
    const replacement = active().find((item) => item.noiseKey === browser.noiseKey);
    remove(replacement ?? browser, now, "unlink");

    return browser;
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

  const removeActive = (now: number) => {
    for (const browser of active())
      remove(browser, now, Date.parse(browser.expiresAt ?? "") <= now ? "idle" : "disable");
  };

  const gone = db.transaction((prior: Binding, now: number) => {
    removeActive(now);
    const next = Binding.make({ ...prior, gone: true });
    db.query("UPDATE web_app_binding SET json=? WHERE id=1").run(JSON.stringify(next));

    return next;
  });

  const bind = db.transaction(
    (next: Binding | null, now: number, hostId: string): Removal | null => {
      const prior = current();

      const replace =
        next === null ||
        prior?.account.issuer !== next.account.issuer ||
        prior.account.personId !== next.account.personId;

      if (replace) {
        removeActive(now);
        db.exec(
          "DELETE FROM web_app_binding; DELETE FROM web_app_announcements WHERE device IS NULL"
        );
      }

      if (next !== null)
        db.query(`INSERT INTO web_app_binding VALUES(1,?, '[]')
      ON CONFLICT(id) DO UPDATE SET json=excluded.json`).run(JSON.stringify(next));

      if (!prior) return null;
      // A new capability for the same Account retires only the old secret, never its listing.
      const pending = { prior, hostId: replace && !prior.gone ? hostId : null };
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
        .query("SELECT 1 FROM web_app_tombstones WHERE noise=? AND idle_cutoff >= ? LIMIT 1")
        .get(noiseKey, claims.auth_time * 1000);

      if (stale !== null) return new WebAppStatementRejected({ reason: "passkey-stale" });

      if (prior !== undefined && prior.relayAddress !== relayAddress)
        return new WebAppStatementRejected({ reason: "address" });

      if (prior === undefined && (browsers.length >= WEB_APP_MAX_BROWSERS || arrivalsFull()))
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
    gone,
    allowArrivalPush,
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
