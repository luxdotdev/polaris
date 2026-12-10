import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SessionId } from "@polaris/protocol";
import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Exit, Redacted, Scope } from "effect";
import { REDACTED, sessionSecretFiles, type SessionSecretFiles } from "./sessionFiles.ts";

const SESSIONS = ["s1", "s2"] as const;

type SKey = (typeof SESSIONS)[number];

const SLOTS = [0, 1] as const;

type Slot = (typeof SLOTS)[number];

const secretValue = (session: SKey, slot: Slot) => `k_sec_${session}_${slot}_val`;

const segmentOf = (session: SKey) => Buffer.from(session, "utf8").toString("hex");

type Act =
  | { op: "write"; session: SKey; slot: Slot }
  | { op: "discard"; session: SKey; slot: Slot }
  | { op: "forget"; session: SKey };

type Reply = { ok: boolean; error?: string };

interface SessionSnap {
  dirExists: boolean;
  diskValues: string[];
  tmpFiles: number;
  liveValues: string[];
}

type Snap = Record<SKey, SessionSnap>;

interface App {
  root: string;
  scope: Scope.Closeable;
  files: SessionSecretFiles;
  paths: Map<string, string>;
}

const slotKey = (session: SKey, slot: Slot) => `${session}:${slot}`;

const inspectSession = (app: App, session: SKey): SessionSnap => {
  const dir = join(app.root, segmentOf(session));
  const dirExists = existsSync(dir);
  const diskValues: string[] = [];
  let tmpFiles = 0;

  if (dirExists) {
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith(".tmp")) tmpFiles++;
      else diskValues.push(readFileSync(join(dir, entry), "utf8"));
    }
  }

  diskValues.sort();

  const liveValues = SLOTS.flatMap((slot) => {
    const value = secretValue(session, slot);

    return app.files.redactText(value) === REDACTED ? [value] : [];
  }).sort();

  return { dirExists, diskValues, tmpFiles, liveValues };
};

const secretHost = host<App, Act, Reply, Snap>({
  open: async (ctx) => {
    const root = join(ctx.dataDir, "secrets");
    const scope = Effect.runSync(Scope.make());

    const files = await Effect.runPromise(
      sessionSecretFiles(root, { ttlMs: 60_000 }).pipe(Effect.provideService(Scope.Scope, scope))
    );

    return { root, scope, files, paths: new Map() };
  },
  act: async (app, action) => {
    if (action.op === "write") {
      const sid = SessionId.make(action.session);
      const path = app.files.reserve(sid);
      app.paths.set(slotKey(action.session, action.slot), path);
      const value = secretValue(action.session, action.slot);

      try {
        await Effect.runPromise(app.files.write(sid, path, Redacted.make(value)));

        return { ok: true };
      } catch (cause) {
        const message = (cause instanceof Error ? cause.message : String(cause))
          .replaceAll(app.root, "<root>")
          .replace(/\/[0-9a-f]{32}(\.tmp)?/g, "/<file>$1");

        return { ok: false, error: message };
      }
    }

    if (action.op === "discard") {
      const path = app.paths.get(slotKey(action.session, action.slot));

      if (path !== undefined) await Effect.runPromise(app.files.discard(path));

      return { ok: true };
    }

    await Effect.runPromise(app.files.forget(SessionId.make(action.session)));

    return { ok: true };
  },
  observe: (app) => ({
    s1: inspectSession(app, "s1"),
    s2: inspectSession(app, "s2"),
  }),
  close: async (app) => {
    await Effect.runPromise(Scope.close(app.scope, Exit.void));
    rmSync(app.root, { recursive: true, force: true });
  },
});

interface State {
  step: number;
  roundForgets: SKey[];
  roundWrites: SKey[];
  roundDiscards: SKey[];
}

export default test<Act, State, { store: typeof secretHost }>({
  id: "session-secret-files",
  maxSteps: 10,
  concurrency: 2,
  hosts: { store: secretHost },
  state: () => ({ step: 0, roundForgets: [], roundWrites: [], roundDiscards: [] }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "write", session: "s1", slot: 0 }, 3),
      choice<Act>({ op: "write", session: "s1", slot: 1 }, 2),
      choice<Act>({ op: "discard", session: "s1", slot: 0 }, 2),
      choice<Act>({ op: "forget", session: "s1" }, 3),
      choice<Act>({ op: "write", session: "s2", slot: 0 }, 1),
      choice<Act>({ op: "forget", session: "s2" }, 1),
    ];
  },
  act(w, a) {
    if (w.state.step !== w.step) {
      w.state.step = w.step;
      w.state.roundForgets = [];
      w.state.roundWrites = [];
      w.state.roundDiscards = [];
    }

    if (a.op === "forget") w.state.roundForgets.push(a.session);
    else if (a.op === "write") w.state.roundWrites.push(a.session);
    else w.state.roundDiscards.push(a.session);
    w.hosts.store.send(a);
  },
  reply(w, sent, raw) {
    // SAFETY: secretHost.act always returns a Reply object.
    const reply = raw as Reply;

    if (sent.action.op === "write" && !reply.ok) {
      if (
        w.state.roundForgets.includes(sent.action.session) &&
        /\b(?:ENOENT|EINVAL|EEXIST)\b/.test(reply.error ?? "")
      )
        knownBug("sessionFiles-write-forget-race-fs-error", { issue: "ENG-1441" });
      assert(reply.ok, "write-succeeds", reply.error ?? "write failed");
    }
  },
  check(w) {
    for (const session of SESSIONS) {
      const snap = w.snapshots.store[session];
      expect(snap.tmpFiles, `no-stray-tmp-${session}`).toEqual(0);

      const forgetDiscardRace =
        w.state.roundForgets.includes(session) &&
        w.state.roundDiscards.includes(session) &&
        !w.state.roundWrites.includes(session) &&
        snap.liveValues.length === 0 &&
        (snap.dirExists || snap.diskValues.length > 0);

      if (forgetDiscardRace)
        knownBug("sessionFiles-forget-discard-leaves-files", { issue: "ENG-1441" });

      const writeForgetGhostLive =
        w.state.roundForgets.includes(session) &&
        w.state.roundWrites.includes(session) &&
        snap.diskValues.length === 0 &&
        snap.liveValues.length > 0;

      if (writeForgetGhostLive)
        knownBug("sessionFiles-write-forget-ghost-live", { issue: "ENG-1441" });

      expect([...new Set(snap.diskValues)].sort(), `disk-matches-live-${session}`).toEqual(
        snap.liveValues
      );

      if (w.state.roundForgets.includes(session) && !w.state.roundWrites.includes(session)) {
        expect(snap.dirExists, `forget-removes-dir-${session}`).toEqual(false);
        expect(snap.liveValues, `forget-clears-live-${session}`).toEqual([]);
      }
    }
  },
});
