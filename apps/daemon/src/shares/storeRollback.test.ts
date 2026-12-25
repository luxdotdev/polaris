import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { ShareId, ShareLogEntry } from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import { tempDir } from "../platform/tempDir.testing.ts";
import { ShareStore } from "./store.ts";

const shareId = ShareId.make("share_1");

const logged = { shareId, at: "2026-11-16T00:00:00.000Z", actor: null };

const accepted = ShareLogEntry.cases.Accepted.make(logged);

const added = ShareLogEntry.cases.DeviceAdded.make({
  ...logged,
  deviceKey: "admitted",
  deviceName: null,
});

const refused = (deviceKey: string) =>
  ShareLogEntry.cases.DeviceRefused.make({ ...logged, deviceKey, reason: "person" });

const revoked = ShareLogEntry.cases.Revoked.make(logged);

const legacyEntry = Schema.Union([
  ShareLogEntry.cases.Invited,
  ShareLogEntry.cases.Accepted,
  ShareLogEntry.cases.DeviceAdded,
  ShareLogEntry.cases.Renewed,
  ShareLogEntry.cases.Granted,
  ShareLogEntry.cases.Revoked,
  ShareLogEntry.cases.Expired,
]);

const decodeLegacyLog = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ entry: Schema.fromJsonString(legacyEntry) }))
);

const encodeEntry = Schema.encodeSync(Schema.fromJsonString(ShareLogEntry));

// The previous Daemon queried this table and decoded the whole array in one go.
const readLegacyLog = (path: string) => {
  using db = new Database(path, { readonly: true });
  const rows = db.query("SELECT entry FROM share_log WHERE share_id = ? ORDER BY seq").all(shareId);

  return Option.getOrElse(decodeLegacyLog(rows), () => []).map(({ entry }) => entry);
};

const writeLegacyRows = (path: string, ...entries: ReadonlyArray<ShareLogEntry>) => {
  using db = new Database(path, { create: true });
  db.exec(`CREATE TABLE IF NOT EXISTS share_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, share_id TEXT NOT NULL, entry TEXT NOT NULL
  )`);
  const insert = db.query("INSERT INTO share_log (share_id, entry) VALUES (?, ?)");

  for (const entry of entries) insert.run(entry.shareId, encodeEntry(entry));
};

const withStore = <A>(
  path: string,
  use: (store: ShareStore["Service"]) => Effect.Effect<A, unknown>
) =>
  Effect.runPromise(Effect.flatMap(ShareStore, use).pipe(Effect.provide(ShareStore.layer(path))));

test("a Share log survives rollback and resumes in append order after re-upgrade", async () => {
  const path = join(tempDir(), "shares.sqlite");
  const first = refused("first");
  const second = refused("second");
  const third = refused("third");
  writeLegacyRows(path, accepted);
  expect(readLegacyLog(path)).toEqual([accepted]);

  const before = await withStore(path, (store) =>
    Effect.gen(function* () {
      yield* store.refuseDevice(first);
      yield* store.addDevice(shareId, added.deviceKey, added);
      yield* store.refuseDevice(second);
      yield* store.refuseDevice(third);

      return yield* store.log(shareId);
    })
  );

  expect(before).toEqual([accepted, first, added, second, third]);
  expect(readLegacyLog(path)).toEqual([accepted, added]);
  writeLegacyRows(path, revoked);
  expect(readLegacyLog(path)).toEqual([accepted, added, revoked]);

  expect(await withStore(path, (store) => store.log(shareId))).toEqual([
    accepted,
    first,
    added,
    second,
    third,
    revoked,
  ]);
});
