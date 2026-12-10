import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ManagedRuntime, Option, Schema } from "effect";
import { pathOf, readSealed } from "./files.ts";
import { type Sealer, SecureStorage } from "./index.ts";
import { testSealer } from "./secure.testing.ts";

const KEYS = ["github/tokens/1", "github/tokens/2"] as const;

type Key = (typeof KEYS)[number];

const VALUES = ["v1", "v2", "v3"] as const;

type Val = (typeof VALUES)[number];

const Envelope = Schema.Struct({ g: Schema.Number, v: Schema.String });

const decodeEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(Envelope));

type Act =
  | { readonly op: "set"; readonly key: Key; readonly value: Val }
  | { readonly op: "get"; readonly key: Key }
  | { readonly op: "delete"; readonly key: Key }
  | { readonly op: "rotate" };

interface Reply {
  readonly op: Act["op"];
  readonly key?: Key;
  readonly value: string | null;
}

interface Snap {
  readonly stored: Readonly<Record<Key, string | null>>;
  readonly keyGen: number;
}

interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface SealState {
  keyGen: number;
  holdNextOpen: boolean;
  openEntered: Gate | null;
  openGate: Gate | null;
}

interface SecureApp extends SealState {
  readonly dir: string;
  readonly runtime: ManagedRuntime.ManagedRuntime<SecureStorage, never>;
  readonly baseSealer: Sealer;
}

const createApp = (dataDir: string): SecureApp => {
  const dir = join(dataDir, "secure");
  const baseSealer = testSealer();

  const sealState: SealState = {
    keyGen: 1,
    holdNextOpen: false,
    openEntered: null,
    openGate: null,
  };

  const sealer: Sealer = {
    backend: () => baseSealer.backend(),
    seal: (plain) => baseSealer.seal(JSON.stringify({ g: sealState.keyGen, v: plain })),
    open: async (sealed) => {
      if (sealState.holdNextOpen && sealState.openGate === null) {
        sealState.holdNextOpen = false;
        const gate = Promise.withResolvers<void>();

        sealState.openGate = gate;
        sealState.openEntered?.resolve();
        await gate.promise;
      }

      const opened = await baseSealer.open(sealed);
      const env = decodeEnvelope(opened.text);

      return { text: env.v, shouldReEncrypt: env.g < sealState.keyGen };
    },
  };

  const runtime = ManagedRuntime.make(SecureStorage.files({ dir, sealer }));

  return Object.assign(sealState, { dir, runtime, baseSealer });
};

const releaseGate = (app: SecureApp) => {
  if (app.openGate === null) return;
  const gate = app.openGate;

  app.openGate = null;
  gate.resolve();
};

const runOne = async (app: SecureApp, a: Act): Promise<Reply> => {
  if (a.op === "rotate") {
    app.keyGen += 1;

    return { op: a.op, value: null };
  }

  if (a.op === "set") {
    await app.runtime.runPromise(SecureStorage.use((s) => s.set(a.key, a.value)));

    return { op: a.op, key: a.key, value: a.value };
  }

  if (a.op === "delete") {
    await app.runtime.runPromise(SecureStorage.use((s) => s.delete(a.key)));

    return { op: a.op, key: a.key, value: null };
  }

  const got = await app.runtime.runPromise(SecureStorage.use((s) => s.get(a.key)));

  return { op: a.op, key: a.key, value: Option.getOrNull(got) };
};

const readStoredValue = async (app: SecureApp, key: Key): Promise<string | null> => {
  const sealed = await readSealed(pathOf(app.dir, key));

  if (Option.isNone(sealed)) return null;

  const opened = await app.baseSealer.open(sealed.value);

  return decodeEnvelope(opened.text).v;
};

const secureHost = host<SecureApp, Act, Reply, Snap>({
  open: (ctx) => createApp(ctx.dataDir),
  act: (app, a) => runOne(app, a),
  round: async (app, actions) => {
    const getIndex = actions.findIndex((a) => a.op === "get");

    if (actions.length < 2 || getIndex === -1) {
      const replies: Array<Reply> = [];

      for (const a of actions) replies.push(await runOne(app, a));

      return replies;
    }

    // Hold the first `get` mid-open so the other action in the round runs before reseal.
    app.holdNextOpen = true;
    app.openEntered = Promise.withResolvers<void>();
    const getAction = actions[getIndex]!;
    const getPromise = runOne(app, getAction);

    await Promise.race([app.openEntered.promise, getPromise]);
    app.holdNextOpen = false;
    app.openEntered = null;

    const replies: Array<Reply | undefined> = Array.from({ length: actions.length });

    for (let i = 0; i < actions.length; i++) {
      if (i === getIndex) continue;
      replies[i] = await runOne(app, actions[i]!);
    }

    releaseGate(app);
    replies[getIndex] = await getPromise;

    return replies.map((r) => r!);
  },
  observe: async (app) => ({
    stored: {
      "github/tokens/1": await readStoredValue(app, "github/tokens/1"),
      "github/tokens/2": await readStoredValue(app, "github/tokens/2"),
    },
    keyGen: app.keyGen,
  }),
  close: async (app) => {
    releaseGate(app);
    await app.runtime.dispose();
    rmSync(app.dir, { recursive: true, force: true });
  },
});

interface State {
  step: number;
  prevStored: Record<Key, string | null>;
  stepWriters: Record<Key, Array<string | null>>;
  stepHadGet: Record<Key, boolean>;
}

const emptyWriters = (): Record<Key, Array<string | null>> => ({
  "github/tokens/1": [],
  "github/tokens/2": [],
});

const emptyGets = (): Record<Key, boolean> => ({
  "github/tokens/1": false,
  "github/tokens/2": false,
});

const checkKeyState = (
  key: Key,
  actual: string | null,
  prev: string | null,
  writers: ReadonlyArray<string | null>,
  hadGet: boolean
) => {
  if (writers.length === 0) {
    expect(actual, "reads-preserve-value").toEqual(prev);

    return;
  }

  const onlyDelete = writers.every((v) => v === null);

  if (onlyDelete) {
    if (actual !== null && hadGet && actual === prev) {
      knownBug("secure-reencrypt-resurrects-deleted", { issue: "ENG-1441" });
    }

    assert(
      actual === null,
      "deleted-secret-stays-deleted",
      `${key} returned ${JSON.stringify(actual)} after delete`
    );

    return;
  }

  if (!writers.includes(actual) && hadGet && actual === prev) {
    knownBug("secure-reencrypt-lost-update", { issue: "ENG-1441" });
  }

  assert(
    writers.includes(actual),
    "last-set-wins",
    `${key} has ${JSON.stringify(actual)}, expected one of ${JSON.stringify(writers)}`
  );
};

export default test<Act, State, { secure: typeof secureHost }>({
  id: "secure-storage",
  maxSteps: 12,
  concurrency: 2,
  hosts: { secure: secureHost },
  state: () => ({
    step: 0,
    prevStored: { "github/tokens/1": null, "github/tokens/2": null },
    stepWriters: emptyWriters(),
    stepHadGet: emptyGets(),
  }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "set", key: "github/tokens/1", value: "v1" }, 2),
      choice<Act>({ op: "set", key: "github/tokens/1", value: "v2" }, 2),
      choice<Act>({ op: "get", key: "github/tokens/1" }, 3),
      choice<Act>({ op: "delete", key: "github/tokens/1" }, 2),
      choice<Act>({ op: "set", key: "github/tokens/2", value: "v3" }, 1),
      choice<Act>({ op: "get", key: "github/tokens/2" }, 1),
      choice<Act>({ op: "rotate" }, 2),
    ];
  },
  act(w, a) {
    if (w.state.step !== w.step) {
      w.state.step = w.step;
      w.state.prevStored = { ...w.snapshots.secure.stored };
      w.state.stepWriters = emptyWriters();
      w.state.stepHadGet = emptyGets();
    }

    if (a.op === "set") w.state.stepWriters[a.key].push(a.value);
    else if (a.op === "delete") w.state.stepWriters[a.key].push(null);
    else if (a.op === "get") w.state.stepHadGet[a.key] = true;

    w.hosts.secure.send(a);
  },
  check(w) {
    if (w.step === 0) return;

    const stored = w.snapshots.secure.stored;

    for (const key of KEYS) {
      checkKeyState(
        key,
        stored[key],
        w.state.prevStored[key],
        w.state.stepWriters[key],
        w.state.stepHadGet[key]
      );
    }
  },
});
