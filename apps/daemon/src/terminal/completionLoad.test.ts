/** Terminal completion's first load fails: its cause is logged, and the next request loads it again. */
import { afterAll, expect, test } from "bun:test";
import { TerminalCompletionError } from "@polaris/protocol";
import { Effect, Layer, Logger } from "effect";
import { RpcTest } from "effect/rpc";
import { makeFakeBlobChannel } from "../files/testing.ts";
import { removeTempDir, tempDir } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { terminalCompletion } from "./completion/index.ts";
import { TerminalCompletionModule, TerminalRpcs, TerminalRpcsLive } from "./TerminalRpcs.ts";
import { TerminalsLive } from "./Terminals.ts";

let failures = 0;

const loadCompletion = async () => {
  if (failures-- > 0) throw new Error("EMFILE: too many open files");

  return { terminalCompletion };
};

const root = tempDir("polaris-completion-load-");

afterAll(() => removeTempDir(root));

test("a failed load of terminal completion logs its cause, and the next request works", async () => {
  failures = 1;
  const logs: Array<string> = [];
  const logger = Logger.make((entry) => logs.push(Logger.formatSimple.log(entry)));

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(TerminalRpcs);

        const { terminalId } = yield* client["terminal.open"]({
          cwd: root,
          cols: 80,
          rows: 24,
          argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
        });

        const generate = client["terminal.completionGenerate"]({
          terminalId,
          cwd: root,
          script: [process.execPath, "--no-env-file", "-e", "console.log('ready')"],
        });

        expect(yield* Effect.flip(generate)).toEqual(
          new TerminalCompletionError({ message: "Could not load terminal completion" })
        );
        expect(logs.join("\n")).toContain("EMFILE: too many open files");
        expect((yield* generate).stdout).toBe("ready\n");
      })
    ).pipe(
      Effect.provide(
        TerminalRpcsLive.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              TerminalsLive,
              EventStore.layerSqlite(":memory:"),
              makeFakeBlobChannel().layer
            )
          )
        )
      ),
      Effect.provideService(TerminalCompletionModule, loadCompletion),
      Effect.provideService(Logger.CurrentLoggers, new Set([logger]))
    )
  );
});
