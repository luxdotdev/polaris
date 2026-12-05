/**
 * A Daemon that spawns a Loop's command and is killed before it lets it run, for
 * `record.test.ts`: prints the held process's pid, then dies with no cleanup.
 */
import { startLoopCommand } from "./process.ts";

const [command = "", cwd = "."] = process.argv.slice(2);

const run = startLoopCommand({ command, cwd, timeoutMs: 60_000 });

if ("failed" in run) process.exit(2);

process.stdout.write(`${run.pid}\n`, () => process.kill(process.pid, "SIGKILL"));
