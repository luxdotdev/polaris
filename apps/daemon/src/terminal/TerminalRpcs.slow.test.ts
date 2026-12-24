/** `terminal.open` through the real handler, store and terminals: whose environment a terminal gets. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  DomainEvent,
  PullRequestRef,
  RepoRef,
  ReviewCheckout,
  ReviewCheckoutId,
  ReviewSubject,
  TerminalAttach,
  TerminalAttachBinary,
  TerminalCompletionError,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Layer, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { makeFakeBlobChannel } from "../files/testing.ts";
import { removeTempDir, tempDir } from "../git/testing.ts";
import { posixTest } from "../platform/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { TerminalRpcs, TerminalRpcsLive } from "./TerminalRpcs.ts";
import { Terminals, TerminalsLive } from "./Terminals.ts";

/** Named like the secrets a Daemon may hold; the values are markers, not credentials. */
const AMBIENT = {
  OPENAI_API_KEY: "marker-openai",
  ANTHROPIC_API_KEY: "marker-anthropic",
  GITHUB_TOKEN: "marker-github",
  SSH_AUTH_SOCK: "/tmp/marker-agent.sock",
  POLARIS_TEST_MARKER: "marker-polaris",
};

const cleanup: Array<string> = [];

let userPath: string | undefined;

afterEach(() => {
  if (userPath !== undefined) process.env.PATH = userPath;
  userPath = undefined;

  for (const key of Object.keys(AMBIENT)) delete process.env[key];

  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const at = "2026-10-01T00:00:00.000Z";

const checkoutAt = (path: string) =>
  new ReviewCheckout({
    id: ReviewCheckoutId.make("rc"),
    workspaceId: WorkspaceId.make("ws"),
    subject: ReviewSubject.cases.PullRequest.make({
      pullRequest: new PullRequestRef({
        repo: new RepoRef({ host: "github.com", owner: "acme", name: "app" }),
        number: 7,
      }),
      baseRef: "main",
    }),
    path,
    state: "ready",
    blocked: null,
    head: "h",
    mergeBase: "m",
    latestHead: "h",
    latestBase: "b",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: at,
    updatedAt: at,
  });

const recordCheckout = (store: EventStore["Service"], checkout: string) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.ReviewCheckoutOpened.make({ checkout: checkoutAt(checkout) }),
      ]),
  });

const runningTerminal = (cwd: string) => ({
  cwd,
  cols: 80,
  rows: 24,
  argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
});

const terminalLayer = TerminalRpcsLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(TerminalsLive, EventStore.layerSqlite(":memory:"), makeFakeBlobChannel().layer)
  )
);

const Attached = TerminalAttach.successSchema.success;

const windows = process.platform === "win32";

/** Prints the environment; `cmd /c set` on Windows. */
const PRINT_ENV = windows ? ["cmd.exe", "/d", "/c", "set"] : ["/usr/bin/env"];

/** Opens `env` in each cwd after recording a Review Checkout at `checkout`; answers each output. */
const envIn = (checkout: string, cwds: ReadonlyArray<string>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* recordCheckout(store, checkout);
        const client = yield* RpcTest.makeClient(TerminalRpcs);

        return yield* Effect.forEach(cwds, (cwd) =>
          Effect.gen(function* () {
            const { terminalId } = yield* client["terminal.open"]({
              cwd,
              cols: 200,
              rows: 50,
              argv: PRINT_ENV,
            });

            const items = yield* client["terminal.attach"]({ terminalId }).pipe(
              Stream.runCollect,
              Effect.timeout("5 seconds")
            );

            return items
              .map((item) =>
                Attached.guards.Output(item) ? new TextDecoder().decode(item.data) : ""
              )
              .join("");
          })
        );
      }).pipe(Effect.provide(terminalLayer))
    )
  );

test("completion uses the stricter cwd policy and rejects paths outside the Terminal's start directory", async () => {
  Object.assign(process.env, AMBIENT);
  const root = tempDir("polaris-completion-env-");
  cleanup.push(root);
  const checkout = join(root, "review");
  mkdirSync(checkout);
  const nested = join(checkout, "nested");
  mkdirSync(nested);
  const escape = join(checkout, "escape");
  symlinkSync(root, escape, "junction");

  const results = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* recordCheckout(store, checkout);
        const client = yield* RpcTest.makeClient(TerminalRpcs);

        const open = (cwd: string) => client["terminal.open"](runningTerminal(cwd));

        const repo = yield* open(checkout);
        const user = yield* open(root);

        const script = [
          process.execPath,
          "--no-env-file",
          "-e",
          'console.log(JSON.stringify({ term: process.env.TERM, marker: "POLARIS_TEST_MARKER" in process.env }))',
        ];

        return yield* Effect.all([
          client["terminal.completionGenerate"]({ ...repo, cwd: nested, script }),
          client["terminal.completionGenerate"]({ ...user, cwd: nested, script }),
          client["terminal.completionGenerate"]({ ...user, cwd: root, script }),
          Effect.flip(client["terminal.completionGenerate"]({ ...repo, cwd: root, script })),
          Effect.flip(client["terminal.completionGenerate"]({ ...repo, cwd: escape, script })),
        ]);
      }).pipe(Effect.provide(terminalLayer))
    )
  );

  const [repositoryInside, userInside, userOutside, rejectedParent, rejectedLink] = results;

  expect(repositoryInside.stdout).toBe('{"term":"xterm-256color","marker":false}\n');
  expect(userInside.stdout).toBe('{"term":"xterm-256color","marker":false}\n');
  expect(userOutside.stdout).toBe('{"term":"xterm-256color","marker":true}\n');

  expect(rejectedParent).toEqual(new TerminalCompletionError({ message: "Invalid generator cwd" }));
  expect(rejectedLink).toEqual(rejectedParent);
});

posixTest("the tool is a shell script")(
  "V-146: a generator that names a Review Checkout's file from outside it gets the repository environment",
  async () => {
    Object.assign(process.env, AMBIENT);
    const root = tempDir("polaris-completion-tool-");
    cleanup.push(root);
    const checkout = join(root, "review");
    mkdirSync(checkout);
    const print = '#!/bin/sh\necho "marker=${POLARIS_TEST_MARKER+set}"\n';

    for (const tool of [join(checkout, "tool"), join(root, "own-tool")])
      writeFileSync(tool, print, { mode: 0o755 });
    symlinkSync(join(checkout, "tool"), join(root, "link"));
    mkdirSync(join(checkout, "bin"));
    symlinkSync(join(checkout, "bin"), join(root, "bin"));
    writeFileSync(join(checkout, "bin", "on-path"), print, { mode: 0o755 });
    userPath = process.env.PATH;
    process.env.PATH = `${userPath}:${join(checkout, "bin")}`;

    const review = [
      ["./review/tool", "--help"],
      [join(checkout, "tool")],
      ["./link"],
      ["/bin/sh", "review/tool"],
      ["/bin/sh", "-c", "true; ./review/tool"],
      "./review/tool --help",
      "./'rev'iew/tool",
      "./rev\\iew/tool",
      "./rev*/tool",
      "D=review; ./$D/tool",
      "cd review; ./tool",
      ["/bin/sh", "-c", "./bin/../tool"],
      "on-path",
      ["/usr/bin/env", "on-path"],
      "sh -c './rev*/tool'",
      ["/bin/sh", "-c", "sh -c 'D=review; ./$D/tool'"],
      ["/usr/bin/env", "-C", "..", `./${basename(root)}/review/tool`],
    ];

    const own = [["./own-tool"], "./own-tool --help", "true | ./own-tool 'a b' \"c\""];
    const scripts = [...review, ...own];

    const outputs = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          yield* recordCheckout(store, checkout);
          const client = yield* RpcTest.makeClient(TerminalRpcs);
          const user = yield* client["terminal.open"](runningTerminal(root));

          return yield* Effect.forEach(scripts, (script) =>
            client["terminal.completionGenerate"]({ ...user, cwd: root, script, timeoutMs: 5_000 })
          );
        }).pipe(Effect.provide(terminalLayer))
      )
    );

    expect(outputs.map((output) => output.stdout.trim())).toEqual([
      ...review.map(() => "marker="),
      ...own.map(() => "marker=set"),
    ]);
  },
  60_000
);

test("a newly recorded Review Checkout does not reuse results cached before its policy applied", () => {
  const root = tempDir("polaris-completion-cache-policy-");
  const checkout = join(root, "review");
  mkdirSync(checkout);

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const client = yield* RpcTest.makeClient(TerminalRpcs);
        const opened = yield* client["terminal.open"](runningTerminal(root));

        const generate = client["terminal.completionGenerate"]({
          ...opened,
          cwd: checkout,
          script: [process.execPath, "--no-env-file", "-e", "console.log('ready')"],
        });

        expect(yield* generate).toMatchObject({ stdout: "ready\n", cached: false });
        expect(yield* generate).toMatchObject({ stdout: "ready\n", cached: true });
        yield* recordCheckout(store, checkout);
        expect(yield* generate).toMatchObject({ stdout: "ready\n", cached: false });
      }).pipe(Effect.provide(terminalLayer))
    )
  );
});

describe("terminal.open", () => {
  test("the environment classifier and Terminal use the same canonical working directory", async () => {
    const root = tempDir("polaris-open-canonical-");
    cleanup.push(root);
    const cwd = join(root, "workspace");
    const alias = join(root, "shortcut");
    mkdirSync(cwd);
    symlinkSync(cwd, alias, "junction");

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const terminals = yield* Terminals;

          const terminalId = yield* terminals.open({
            ...runningTerminal(alias),
            environment: (path) => Effect.succeed(path === cwd ? "repository" : "user"),
          });

          const context = yield* terminals.completionContext(terminalId);
          expect(context).toMatchObject({ cwd, environment: "repository" });
        }).pipe(Effect.provide(TerminalsLive))
      )
    );
  });

  test("a Review Checkout's terminals get only the allowlist; others keep the user's environment", async () => {
    Object.assign(process.env, AMBIENT);
    const root = tempDir("polaris-review-env-");
    cleanup.push(root);
    const checkout = join(root, "pr-7");
    mkdirSync(join(checkout, "src"), { recursive: true });
    symlinkSync(checkout, join(root, "linked"), "junction");
    const elsewhere = join(root, "workspace");
    mkdirSync(elsewhere);

    // Recorded through the link, opened through either path: both sides are compared canonically.
    const [inside, nested, linked, outside] = await envIn(join(root, "linked"), [
      checkout,
      join(checkout, "src"),
      join(root, "linked"),
      elsewhere,
    ]);

    for (const output of [inside!, nested!, linked!]) {
      for (const value of Object.values(AMBIENT)) expect(output).not.toContain(value);

      // ConPTY wraps a long PATH at the terminal's width, so Windows checks a short base key.
      if (windows) expect(output).toContain(`SystemRoot=${process.env.SystemRoot}`);
      else {
        expect(output).toContain(`PATH=${process.env.PATH}`);
        expect(output).toContain(`HOME=${process.env.HOME}`);
        expect(output).toContain("TERM=xterm-256color");
      }
    }

    for (const value of Object.values(AMBIENT)) expect(outside).toContain(value);
  }, 60_000);

  test.skipIf(windows)(
    "terminal.attachBinary reports exact replayBytes matching the replay prefix in its blob (V-175)",
    async () => {
      const root = tempDir("polaris-binary-replay-");
      cleanup.push(root);
      const blobs = makeFakeBlobChannel();

      const layer = TerminalRpcsLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(TerminalsLive, EventStore.layerSqlite(":memory:"), blobs.layer)
        )
      );

      const Binary = TerminalAttachBinary.successSchema.success;

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(TerminalRpcs);

            const { terminalId } = yield* client["terminal.open"]({
              cwd: root,
              cols: 80,
              rows: 24,
              argv: [
                "/bin/sh",
                "-c",
                "printf 'BEFORE-🚀-REPLAY\\n'; sleep 0.08; printf 'AFTER-LIVE\\n'",
              ],
            });

            // Wait until the pre-attach marker is in scrollback while the post-sleep output is still pending.
            yield* client["terminal.attach"]({ terminalId }).pipe(
              Stream.takeUntil(
                (item) =>
                  Attached.guards.Output(item) &&
                  new TextDecoder().decode(item.data).includes("BEFORE-🚀-REPLAY")
              ),
              Stream.runDrain
            );

            const binaryItems = yield* client["terminal.attachBinary"]({ terminalId }).pipe(
              Stream.runCollect,
              Effect.timeout("5 seconds")
            );

            const outputItem = binaryItems.find(Binary.guards.Output);

            expect(outputItem).toBeDefined();
            const blobBytes = blobs.blobs.get(outputItem!.blobId)!;
            const replayBytes = outputItem!.replayBytes!;

            expect(replayBytes).toBeGreaterThan(0);
            expect(replayBytes).toBeLessThan(blobBytes.byteLength);
            expect(new TextDecoder().decode(blobBytes.subarray(0, replayBytes))).toContain(
              "BEFORE-🚀-REPLAY"
            );
            expect(new TextDecoder().decode(blobBytes.subarray(replayBytes))).toContain(
              "AFTER-LIVE"
            );
          }).pipe(Effect.provide(layer))
        )
      );
    }
  );
});
