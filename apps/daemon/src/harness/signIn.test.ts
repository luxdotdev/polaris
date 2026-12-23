import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HarnessAvailability, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { Availability, HarnessSignIn, SIGN_IN_REFUSED } from "./availability/Availability.ts";
import {
  type HarnessDriver,
  HarnessEvent,
  type HarnessSession,
  type OpenOptions,
} from "./HarnessDriver.ts";
import { DRIVER_CAPABILITIES } from "./capabilities.ts";
import { watchSignIn } from "./signIn.ts";
import { shellFake } from "./testing/shellFake.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

/** A Host whose `codex` is signed in unless `$HOME/signed-out` exists. */
const codexHost = () => {
  const root = newTempDir("polaris-sign-in-");
  dirs.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(bin);
  shellFake(
    bin,
    "codex",
    `if [ "$1" = "--version" ]; then echo "codex-cli 0.158.0"; exit 0; fi
if [ -f "$HOME/signed-out" ]; then echo "Not logged in" >&2; exit 1; fi
echo "Logged in using ChatGPT"`
  );
  const signedOut = join(home, "signed-out");

  return {
    env: { HOME: home, PATH: bin, TMP: tmpdir(), TEMP: tmpdir() },
    signOut: () => writeFileSync(signedOut, ""),
    signIn: () => rmSync(signedOut, { force: true }),
  };
};

/** A Codex driver whose one session emits what the test offers. */
const scriptedDriver = (events: Queue.Queue<HarnessEvent>): HarnessDriver => {
  const session: HarnessSession = {
    events: Stream.fromQueue(events),
    sendTurn: () => Effect.void,
    steer: () => Effect.void,
    interrupt: Effect.void,
    respond: () => Effect.void,
    setPermissionMode: () => Effect.void,
    terminalCommand: Effect.succeed([]),
  };

  return {
    kind: "codex",
    capabilities: DRIVER_CAPABILITIES.codex,
    probe: Effect.succeed({ available: true, version: "0.158.0", detail: null }),
    open: () => Effect.succeed(session),
  };
};

const ended = (status: "completed" | "failed", signInRefused?: true) =>
  HarnessEvent.TurnEnded({ turnId: TurnId.make("t"), status, error: null, signInRefused });

const openOptions: OpenOptions = {
  sessionId: SessionId.make("s1"),
  cwd: "/work/repo",
  permissionMode: "supervised",
  model: null,
  effort: null,
  resumeCursor: null,
};

test("a Turn refused for its sign-in re-probes and shows Codex signed out until sign-in works again (ENG-1153)", async () => {
  const host = codexHost();

  await Effect.runPromise(
    Effect.gen(function* () {
      const availability = yield* Availability;
      const signIn = yield* HarnessSignIn;
      const events = yield* Queue.unbounded<HarnessEvent>();
      const session = yield* watchSignIn(scriptedDriver(events), signIn).open(openOptions);
      yield* Effect.forkScoped(Stream.runDrain(session.events));

      const until = (want: Partial<HarnessAvailability>) =>
        availability.changes.pipe(
          Stream.map((report) => report.harnesses.find((entry) => entry.harness === "codex")),
          Stream.filter(
            (codex): codex is HarnessAvailability =>
              codex !== undefined && codex.status === want.status && codex.detail === want.detail
          ),
          Stream.runHead,
          Effect.timeout("15 seconds")
        );

      const initial = yield* availability.get(false);
      expect(initial.harnesses.find((entry) => entry.harness === "codex")).toMatchObject({
        status: "ready",
        detail: null,
      });

      // The provider refused it and `codex login status` now agrees: the re-probe shows it.
      host.signOut();
      yield* Queue.offer(events, ended("failed", true));
      yield* until({ status: "needs-sign-in", detail: "not signed in" });

      // The user signs in again; the next Turn completes, with no Daemon restart.
      host.signIn();
      yield* Queue.offer(events, ended("completed"));
      yield* until({ status: "ready", detail: null });

      // Refused while `codex login status` still says signed in (an expired token).
      yield* Queue.offer(events, ended("failed", true));
      yield* until({ status: "needs-sign-in", detail: SIGN_IN_REFUSED });

      // A Client's refresh after the sign-in terminal exits clears it.
      expect((yield* signIn.recheck).harnesses.find((e) => e.harness === "codex")).toMatchObject({
        status: "ready",
        detail: null,
      });
    }).pipe(Effect.scoped, Effect.provide(Availability.layer({ env: host.env, bench: false })))
  );
}, 60_000);
