import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "relay-lock-"));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Processes that want the lock at once. */
const HOLDERS = 6;

/** Locks a killed process leaves behind, each of them a chance for two waiters to collide. */
const LEFT = 40;

/** From one lock's start to the next; it only makes a collision likelier. */
const SPACING_MS = 20;

const paths = JSON.stringify(Array.from({ length: LEFT }, (_, i) => join(dir, `left-${i}`)));

const start = (body: string) =>
  Bun.spawn(
    [
      process.execPath,
      "-e",
      `
        import { appendFileSync } from "node:fs";
        import { withBuildLock } from ${JSON.stringify(join(import.meta.dir, "buildLock.ts"))};

        // "+" on entry and "-" on exit, with the lock held a while in between.
        const turn = (path, ms) =>
          withBuildLock(path, () => {
            appendFileSync(path + ".log", "+");
            Bun.sleepSync(ms);
            appendFileSync(path + ".log", "-");
          });
        ${body}
      `,
    ],
    { stdout: "pipe", stderr: "inherit" }
  );

const exits = (children: ReadonlyArray<ReturnType<typeof start>>) =>
  Promise.all(children.map((child) => child.exited));

const clean = Array.from({ length: HOLDERS }, () => 0);

test("processes that build at once take turns", async () => {
  const path = join(dir, "turns", "build");
  const children = clean.map(() => start(`turn(${JSON.stringify(path)}, 80);`));

  expect(await exits(children)).toEqual(clean);
  expect(readFileSync(`${path}.log`, "utf8")).toBe("+-".repeat(HOLDERS));
}, 60_000);

test("locks held by a process that is killed pass to its waiters, one at a time", async () => {
  const holder = start(`
    const hold = ([path, ...rest]) =>
      withBuildLock(path, () => {
        if (rest.length > 0) return hold(rest);
        process.stdout.write("held");
        Bun.sleepSync(60_000);
      });
    hold(${paths});
  `);

  const held = await holder.stdout.getReader().read();
  expect(new TextDecoder().decode(held.value)).toBe("held");

  const go = join(dir, "go");

  // Every waiter tries each lock at the same moment, when a careless takeover collides.
  const waiters = clean.map(() =>
    start(`
      import { existsSync, readFileSync } from "node:fs";
      process.stdout.write("ready");
      while (!existsSync(${JSON.stringify(go)})) Bun.sleepSync(1);
      const at = Number(readFileSync(${JSON.stringify(go)}, "utf8"));
      for (const [i, path] of ${paths}.entries()) {
        while (performance.timeOrigin + performance.now() < at + i * ${SPACING_MS});
        turn(path, 1);
      }
    `)
  );

  await Promise.all(waiters.map((waiter) => waiter.stdout.getReader().read()));
  holder.kill("SIGKILL");
  await holder.exited;
  writeFileSync(`${go}.partial`, String(Date.now() + 100));
  renameSync(`${go}.partial`, go);

  expect(await exits(waiters)).toEqual(clean);
  const logs = readdirSync(dir).filter((name) => /^left-\d+\.log$/.test(name));

  expect(logs.map((name) => readFileSync(join(dir, name), "utf8"))).toEqual(
    Array.from({ length: LEFT }, () => "+-".repeat(HOLDERS))
  );
}, 60_000);
