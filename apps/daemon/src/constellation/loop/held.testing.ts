/**
 * A Daemon that spawns a Loop's command and is killed before it lets it run, for
 * `record.test.ts`: prints the held process's pid, then dies with no cleanup.
 */
import { startLoopCommand } from "./process.ts";

const [command = "", cwd = "."] = process.argv.slice(2);

const run = startLoopCommand(
  { command, cwd, timeoutMs: 60_000 },
  {
    spawn: (argv, options) => {
      // The test observes EOF on the gate's inherited pipe, even after this Daemon is gone.
      const { pid, exited, stdin, stdout } = Bun.spawn(argv, { ...options, stderr: "inherit" });

      const stderr = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (controller) => controller.close(),
      });

      return { pid, exited, stdin, stdout, stderr };
    },
  }
);

if ("failed" in run) process.exit(2);

process.stdout.write(`${run.pid}\n`, () => process.kill(process.pid, "SIGKILL"));
